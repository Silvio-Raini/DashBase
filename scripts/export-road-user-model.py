#!/usr/bin/env python3
"""Exports the RTMDet-tiny checkpoint to the ONNX road-user detector in server/models/analysis/.

The same checkpoint as scripts/export-vehicle-model.py, with a wider input for
the whole frame and with people, bicycles, traffic lights and stop signs.

Needs Python 3.10 with torch==2.1.0, mmcv==2.1.0, mmengine, mmdet==3.3.0,
onnx==1.16.1, onnxsim and onnxruntime. Source and license: server/models/analysis/NOTICE.

    python3 scripts/export-road-user-model.py <checkpoint.pth> <output.onnx>
"""

import hashlib
import io
import sys
from pathlib import Path

import mmdet
import numpy as np
import onnx
import onnxruntime
import onnxsim
import torch
from mmdet.apis import init_detector
from mmdet.utils import register_all_modules
from onnx import TensorProto, helper, numpy_helper

CHECKPOINT_SHA256 = "78e30dcce0c6f594eaff0d6977b84b4103688b4aff0ad1aa16008a8cc854a7fb"
# Must match server/src/video-analysis/detect.ts.
WIDTH, HEIGHT = 640, 384
# COCO classes car, motorcycle, bus, truck, person, bicycle, traffic light, stop sign.
CLASSES = [2, 3, 5, 7, 0, 1, 9, 11]
STRIDES = (8, 16, 32)


class RoadUserDetector(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model
        self.register_buffer("mean", torch.tensor([103.53, 116.28, 123.675]).view(1, 3, 1, 1))
        self.register_buffer("std", torch.tensor([57.375, 57.12, 58.395]).view(1, 3, 1, 1))
        points = []
        for stride in STRIDES:
            ys, xs = torch.meshgrid(
                torch.arange(HEIGHT // stride) * stride, torch.arange(WIDTH // stride) * stride, indexing="ij"
            )
            points.append(torch.stack([xs.flatten(), ys.flatten()], 1).float())
        self.register_buffer("points", torch.cat(points))

    def forward(self, image):
        x = image.permute(0, 3, 1, 2).float()
        scores, offsets = self.model.bbox_head(self.model.extract_feat((x - self.mean) / self.std))
        scores = torch.cat([level[:, CLASSES].flatten(2) for level in scores], 2)[0].t().sigmoid()
        offsets = torch.cat([level.flatten(2) for level in offsets], 2)[0].t()
        boxes = torch.cat([self.points - offsets[:, :2], self.points + offsets[:, 2:]], 1)
        return torch.cat([boxes, scores], 1)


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
    register_all_modules()
    config = Path(mmdet.__file__).parent / ".mim/configs/rtmdet/rtmdet_tiny_8xb32-300e_coco.py"
    net = RoadUserDetector(init_detector(str(config), checkpoint, device="cpu").eval()).eval()
    sample = torch.randint(0, 256, (1, HEIGHT, WIDTH, 3), dtype=torch.uint8, generator=torch.manual_seed(0))
    buffer = io.BytesIO()
    torch.onnx.export(net, sample, buffer, input_names=["image"], output_names=["detections"], opset_version=13)
    model, ok = onnxsim.simplify(onnx.load_from_string(buffer.getvalue()))
    if not ok:
        sys.exit("onnx simplification failed")
    model = store_weights_as_half(model)
    model.doc_string = "RTMDet-tiny (OpenMMLab MMDetection, Apache-2.0), road classes only"
    onnx.checker.check_model(model)
    data = model.SerializeToString()
    actual = onnxruntime.InferenceSession(data).run(None, {"image": sample.numpy()})[0]
    with torch.no_grad():
        expected = net(sample).numpy()
    if np.abs(actual[:, 4:] - expected[:, 4:]).max() > 0.01:
        sys.exit("exported model differs from the checkpoint")
    Path(output).write_bytes(data)


if __name__ == "__main__":
    main(*sys.argv[1:3])
