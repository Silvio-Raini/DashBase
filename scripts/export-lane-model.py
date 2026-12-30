#!/usr/bin/env python3
"""Exports the TwinLiteNet+ small checkpoint to an ONNX lane segmentation model.

Needs Python 3.10+ with torch, numpy, onnx, onnxsim and onnxruntime. The network
below is a reduced copy of model/model.py from TwinLiteNetPlus (MIT license,
Copyright (c) 2025 Chế Quang Huy, see server/models/analysis/LICENSE-twinlitenetplus),
fixed to the "small" configuration.

Source: https://github.com/chequanghuy/TwinLiteNetPlus/tree/90f1b8695ae311d5123b05f8534b2e11e42499d2
Weights: small.pth from the folder linked in that README,
https://drive.google.com/uc?export=download&id=1N7jNsa8P1dM-UevqPRsx6heUpN4L00FJ

    python3 scripts/export-lane-model.py <small.pth> <output.onnx>

Input `image` uint8 [1, 360, 640, 3], BGR, the whole 16:9 frame.
Output `masks` float32 [1, 2, 360, 640]: probability of lane line, drivable area.
"""

import hashlib
import inspect
import io
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime
import onnxsim
import torch
import torch.nn.functional as F
from onnx import TensorProto, helper, numpy_helper
from torch import nn

CHECKPOINT_SHA256 = "0dd3bd7356a5b70e1d21ae60cd09b55641b48bde738393177f94daff17ab6360"
WIDTH, HEIGHT = 640, 360
# The network was trained on 640x360 frames letterboxed to 640x384 with gray 114.
# Without these rows the lane output degrades badly.
PAD = 12
CHANNELS = (8, 16, 32, 64, 128)
DEPTH = (2, 3)
DILATIONS = (1, 2, 4, 8, 16)
BINS = (2, 4)


class ConvBlock(nn.Module):
    def __init__(self, n_in, n_out, stride=1):
        super().__init__()
        self.conv = nn.Conv2d(n_in, n_out, 3, stride=stride, padding=1, bias=False)
        self.bn = nn.BatchNorm2d(n_out)
        self.act = nn.PReLU(n_out)

    def forward(self, x):
        return self.act(self.bn(self.conv(x)))


class NormAct(nn.Module):
    def __init__(self, n):
        super().__init__()
        self.bn = nn.BatchNorm2d(n, eps=1e-3)
        self.act = nn.PReLU(n)

    def forward(self, x):
        return self.act(self.bn(x))


class DilatedConv(nn.Module):
    def __init__(self, n_in, n_out, stride=1, dilation=1):
        super().__init__()
        self.conv = nn.Conv2d(n_in, n_out, 3, stride=stride, padding=dilation, dilation=dilation, bias=False)

    def forward(self, x):
        return self.conv(x)


class SeparableConv(nn.Module):
    def __init__(self, n_in, n_out, kernel=3, dilation=1):
        super().__init__()
        self.depthwise = nn.Conv2d(
            n_in, n_in, kernel, padding=(kernel // 2) * dilation, dilation=dilation, groups=n_in, bias=False
        )
        self.pointwise = nn.Conv2d(n_in, n_out, 1, bias=False)

    def forward(self, x):
        return self.pointwise(self.depthwise(x))


def merge_branches(branches):
    """Hierarchical fusion of the ESP block: each dilated branch adds the previous ones."""
    merged = [branches[0], branches[1]]
    for branch in branches[2:]:
        merged.append(merged[-1] + branch)
    return torch.cat(merged, 1)


class Pyramid(nn.Module):
    """ESP block. With `stride` it uses plain convolutions, otherwise separable ones and a skip."""

    def __init__(self, n_in, n_out, stride):
        super().__init__()
        n = n_out // 5
        widths = [n_out - 4 * n] + [n] * 4
        self.stride = stride
        if stride:
            self.c1 = DilatedConv(n_in, n, stride=2)
            branches = [DilatedConv(n, w, dilation=d) for w, d in zip(widths, DILATIONS)]
            self.bn = nn.BatchNorm2d(n_out, eps=1e-3)
            self.act = nn.PReLU(n_out)
        else:
            self.c1 = SeparableConv(n_in, n, kernel=1)
            branches = [SeparableConv(n, w, dilation=d) for w, d in zip(widths, DILATIONS)]
            self.bn = NormAct(n_out)
        for d, branch in zip(DILATIONS, branches):
            setattr(self, f"d{d}", branch)

    def forward(self, x):
        reduced = self.c1(x)
        merged = merge_branches([getattr(self, f"d{d}")(reduced) for d in DILATIONS])
        return self.act(self.bn(merged)) if self.stride else self.bn(x + merged)


def downsample(x, times):
    for _ in range(times):
        x = F.avg_pool2d(x, 3, stride=2, padding=1)
    return x


class Encoder(nn.Module):
    def __init__(self):
        super().__init__()
        c = CHANNELS
        self.level1 = ConvBlock(3, c[0], stride=2)
        self.b1 = ConvBlock(c[0] + 3, c[1])
        self.level2_0 = Pyramid(c[1], c[2], stride=True)
        self.level2 = nn.ModuleList(Pyramid(c[2], c[2], stride=False) for _ in range(DEPTH[0]))
        self.b2 = ConvBlock(c[3] + 3, c[3] + 3)
        self.level3_0 = Pyramid(c[3] + 3, c[3], stride=True)
        self.level3 = nn.ModuleList(Pyramid(c[3], c[3], stride=False) for _ in range(DEPTH[1]))
        self.b3 = ConvBlock(c[4], c[2])

    def forward(self, x):
        half, quarter = downsample(x, 1), downsample(x, 2)
        first = self.level2_0(self.b1(torch.cat([self.level1(x), half], 1)))
        y = first
        for block in self.level2:
            y = block(y)
        first = self.level3_0(self.b2(torch.cat([y, first, quarter], 1)))
        y = first
        for block in self.level3:
            y = block(y)
        return self.b3(torch.cat([first, y], 1)), half, quarter


class GraphConv(nn.Module):
    def __init__(self, nodes, channels):
        super().__init__()
        self.conv1 = nn.Conv2d(nodes, nodes, 1, bias=False)
        self.relu = nn.PReLU(nodes)
        self.conv2 = nn.Linear(channels, channels, bias=False)

    def forward(self, x):
        return self.conv2(self.relu(self.conv1(x) + x))


def split_bins(x):
    b, c, h, w = (int(v) for v in x.shape)
    x = x.reshape(b, c, BINS[0], h // BINS[0], BINS[1], w // BINS[1]).permute(0, 2, 4, 3, 5, 1)
    return x.reshape(b, BINS[0] * BINS[1], -1, c)


class Attention(nn.Module):
    """Class activation attention over a 2x4 grid of image regions."""

    def __init__(self, c):
        super().__init__()
        nodes, inner = BINS[0] * BINS[1], c // 2
        self.conv_cam = nn.Conv2d(c, c, 1)
        self.gcn = GraphConv(nodes, c)
        self.fuse = nn.Conv2d(nodes, 1, 1)
        self.proj_query = nn.Linear(c, inner)
        self.proj_key = nn.Linear(c, inner)
        self.proj_value = nn.Linear(c, inner)
        self.conv_out = nn.Sequential(nn.Conv2d(inner, c, 1, bias=False), nn.BatchNorm2d(c), nn.PReLU(c))
        self.relu = nn.PReLU(1)

    def forward(self, x):
        b, c, h, w = (int(v) for v in x.shape)
        cam = self.conv_cam(x)
        score = F.avg_pool2d(cam, (h // BINS[0], w // BINS[1])).sigmoid()
        score = score.reshape(b, c, -1).transpose(1, 2).unsqueeze(3)
        pixels = split_bins(x)
        weights = split_bins(cam).softmax(2)
        local = self.gcn(torch.matmul(weights.transpose(2, 3), pixels) * score)
        shared = self.relu(self.fuse(local)).expand(-1, BINS[0] * BINS[1], -1, -1)
        affinity = torch.matmul(self.proj_query(pixels), self.proj_key(local).transpose(2, 3)).softmax(-1)
        out = torch.matmul(affinity, self.proj_value(shared))
        out = out.reshape(b, BINS[0], BINS[1], h // BINS[0], w // BINS[1], c // 2).permute(0, 5, 1, 3, 2, 4)
        return x + self.conv_out(out.reshape(b, c // 2, h, w))


class Upsample(nn.Module):
    def __init__(self, n_in, n_out):
        super().__init__()
        self.deconv = nn.ConvTranspose2d(n_in, n_out, 2, stride=2, bias=False)
        self.bn = nn.BatchNorm2d(n_out, eps=1e-3)
        self.act = nn.PReLU(n_out)

    def forward(self, x):
        return self.act(self.bn(self.deconv(x)))


class UpBlock(nn.Module):
    def __init__(self, n_in, n_out, last=False):
        super().__init__()
        self.up_conv = Upsample(n_in, n_out)
        self.conv1 = None if last else ConvBlock(n_out + 3, n_out)
        self.conv2 = ConvBlock(n_out, n_out)

    def forward(self, x, skip=None):
        x = self.up_conv(x)
        if self.conv1 is not None:
            x = self.conv1(torch.cat([x, skip], 1))
        return self.conv2(x)


class TwinLiteNetPlus(nn.Module):
    def __init__(self):
        super().__init__()
        c = CHANNELS
        self.encoder = Encoder()
        self.caam = Attention(c[2])
        self.conv_caam = ConvBlock(c[2], c[1])
        for task in ("da", "ll"):
            setattr(self, f"up_1_{task}", UpBlock(c[1], c[0]))
            setattr(self, f"up_2_{task}", UpBlock(c[0], 8))
            setattr(self, f"out_{task}", UpBlock(8, 2, last=True))

    def decode(self, task, x, half, quarter):
        x = getattr(self, f"up_1_{task}")(x, quarter)
        x = getattr(self, f"up_2_{task}")(x, half)
        return getattr(self, f"out_{task}")(x)

    def forward(self, x):
        y, half, quarter = self.encoder(x)
        y = self.conv_caam(self.caam(y))
        return self.decode("ll", y, half, quarter), self.decode("da", y, half, quarter)


class LaneSegmenter(nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, image):
        x = image.permute(0, 3, 1, 2).float()[:, [2, 1, 0]] / 255.0
        x = F.pad(x, (0, 0, PAD, PAD), value=114 / 255.0)
        # Softmax over two logits equals the sigmoid of their difference.
        return torch.cat([(o[:, 1:] - o[:, :1])[:, :, PAD:-PAD].sigmoid() for o in self.model(x)], 1)


def store_weights_as_half(model):
    """Halves the file. The runtime folds the casts away and computes in float32."""
    graph = model.graph
    casts = []
    for weight in list(graph.initializer):
        if weight.data_type != TensorProto.FLOAT or np.prod(weight.dims) < 1024:
            continue
        name = weight.name
        half = numpy_helper.from_array(numpy_helper.to_array(weight).astype(np.float16), f"{name}_half")
        graph.initializer.remove(weight)
        graph.initializer.append(half)
        casts.append(helper.make_node("Cast", [half.name], [name], to=TensorProto.FLOAT))
    nodes = casts + list(graph.node)
    del graph.node[:]
    graph.node.extend(nodes)
    return model


def main(checkpoint, output):
    if hashlib.sha256(Path(checkpoint).read_bytes()).hexdigest() != CHECKPOINT_SHA256:
        sys.exit("unexpected checkpoint")
    model = TwinLiteNetPlus()
    model.load_state_dict(torch.load(checkpoint, map_location="cpu", weights_only=True))
    net = LaneSegmenter(model).eval()
    # A smooth gradient exercises both outputs better than noise.
    ramp = torch.linspace(40, 220, HEIGHT)[:, None] + torch.linspace(-30, 30, WIDTH)[None, :]
    sample = ramp.clamp(0, 255).to(torch.uint8)[None, :, :, None].repeat(1, 1, 1, 3)
    buffer = io.BytesIO()
    legacy = {"dynamo": False} if "dynamo" in inspect.signature(torch.onnx.export).parameters else {}
    torch.onnx.export(net, sample, buffer, input_names=["image"], output_names=["masks"], opset_version=13, **legacy)
    exported, ok = onnxsim.simplify(onnx.load_from_string(buffer.getvalue()))
    if not ok:
        sys.exit("onnx simplification failed")
    exported = store_weights_as_half(exported)
    exported.doc_string = "TwinLiteNet+ small (MIT), lane line and drivable area probabilities"
    onnx.checker.check_model(exported)
    data = exported.SerializeToString()
    actual = onnxruntime.InferenceSession(data, providers=["CPUExecutionProvider"]).run(None, {"image": sample.numpy()})[0]
    with torch.no_grad():
        expected = net(sample).numpy()
    if np.abs(actual - expected).max() > 0.02:
        sys.exit("exported model differs from the checkpoint")
    Path(output).write_bytes(data)


if __name__ == "__main__":
    main(*sys.argv[1:3])
