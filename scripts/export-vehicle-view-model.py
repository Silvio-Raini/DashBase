#!/usr/bin/env python3
"""Exports the vehicle view classifier: MobileNetV3 with a front, rear and side head.

Needs Python 3.10+ with torch, timm, safetensors, numpy, onnx, onnxsim and onnxruntime.

Backbone: https://huggingface.co/timm/mobilenetv3_large_100.miil_in21k_ft_in1k
The view head is trained for DashBase; see server/models/analysis/NOTICE.

    python3 scripts/export-vehicle-view-model.py <view.pt> <output.onnx>

Input `image` uint8 [1, 160, 160, 3], BGR, the same crop as the vehicle type model.
Output `probabilities` float32 [1, 3]: front, rear, side.
"""

import inspect
import io
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime
import onnxsim
import timm
import torch
from onnx import TensorProto, helper, numpy_helper

BACKBONE = "mobilenetv3_large_100.miil_in21k_ft_in1k"
SIZE = 160
CLASSES = ["front", "rear", "side"]


class VehicleViewClassifier(torch.nn.Module):
    def __init__(self, backbone):
        super().__init__()
        self.backbone = backbone

    def forward(self, image):
        # Same conversion as the vehicle type model: RGB in [0, 1].
        x = image.permute(0, 3, 1, 2).float()[:, [2, 1, 0]] / 255.0
        return self.backbone(x).softmax(1)


def store_weights_as_half(model):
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
    backbone = timm.create_model(BACKBONE, pretrained=False, num_classes=len(CLASSES))
    backbone.load_state_dict(torch.load(checkpoint, map_location="cpu", weights_only=True))
    net = VehicleViewClassifier(backbone).eval()
    ramp = torch.linspace(30, 220, SIZE)
    sample = (ramp[:, None] * 0.6 + ramp[None, :] * 0.4).to(torch.uint8)[None, :, :, None].repeat(1, 1, 1, 3)
    buffer = io.BytesIO()
    legacy = {"dynamo": False} if "dynamo" in inspect.signature(torch.onnx.export).parameters else {}
    torch.onnx.export(
        net, sample, buffer, input_names=["image"], output_names=["probabilities"], opset_version=13, **legacy
    )
    model, ok = onnxsim.simplify(onnx.load_from_string(buffer.getvalue()))
    if not ok:
        sys.exit("onnx simplification failed")
    model = store_weights_as_half(model)
    model.doc_string = "MobileNetV3-large (timm, Apache-2.0) with vehicle view head: " + ", ".join(CLASSES)
    onnx.checker.check_model(model)
    data = model.SerializeToString()
    session = onnxruntime.InferenceSession(data, providers=["CPUExecutionProvider"])
    actual = session.run(None, {"image": sample.numpy()})[0]
    with torch.no_grad():
        expected = net(sample).numpy()
    if np.abs(actual - expected).max() > 0.02:
        sys.exit("exported model differs from the checkpoint")
    Path(output).write_bytes(data)


if __name__ == "__main__":
    main(*sys.argv[1:3])
