#!/usr/bin/env python3
"""Wraps the Autoware traffic light classifier into an ONNX model with four states.

Needs Python 3.10+ with numpy, onnx and onnxruntime.

Source: https://huggingface.co/AutowareFoundation/traffic_light_classifier
Revision: 527c4905afd8f1bfcc03253529a105f7fa5a6d36
Weights: https://huggingface.co/AutowareFoundation/traffic_light_classifier/resolve/527c4905afd8f1bfcc03253529a105f7fa5a6d36/traffic_light_classifier_mobilenetv2_batch_1.onnx

    python3 scripts/export-traffic-light-model.py <traffic_light_classifier_mobilenetv2_batch_1.onnx> <output.onnx>

Input `image` uint8 [1, 224, 224, 3], BGR. The caller crops the tight box, turns
upright lights (height > 1.3 * width) 90 degrees counterclockwise and resizes.
Output `probabilities` float32 [1, 4]: red, yellow, green, unknown.
"""

import hashlib
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime
from onnx import TensorProto, helper, numpy_helper, version_converter

CHECKPOINT_SHA256 = "455b71b3b20d3a96aa0e49f32714ba50421f668a2f9b9907c30b1346ac8a3703"
SIZE = 224
# Normalization from autoware_traffic_light_classifier, RGB order.
MEAN = [123.675, 116.28, 103.53]
STD = [58.395, 57.12, 57.375]
# lamp_labels.txt of the source model. Arrow combinations count as red.
SOURCE_LABELS = [
    "green", "left,red", "left,red,straight", "red", "red,right", "red,straight",
    "unknown", "yellow", "red,up_left", "red,right,straight", "red,up_right",
]  # fmt: skip
CLASSES = ["red", "yellow", "green", "unknown"]
# A color needs a few bright, saturated pixels of that hue. This removes most
# false colors on unlit or backlit housings. Hue is in degrees.
MIN_SATURATION = 50 / 255
MIN_VALUE = 100.0
MIN_SHARE = 0.005
HUES = {"red": [(0, 31), (310, 361)], "yellow": [(11, 77)], "green": [(70, 201)]}


class Graph:
    def __init__(self, graph):
        self.graph = graph
        self.nodes = []
        self.count = 0

    def const(self, value, dtype=np.float32):
        self.count += 1
        name = f"wrap_c{self.count}"
        self.graph.initializer.append(numpy_helper.from_array(np.array(value, dtype), name))
        return name

    def op(self, kind, *inputs, out=None, **attrs):
        self.count += 1
        out = out or f"wrap_{self.count}"
        self.nodes.append(helper.make_node(kind, list(inputs), [out], **attrs))
        return out

    def flag(self, x):
        return self.op("Cast", x, to=TensorProto.FLOAT)


def color_shares(g, rgb):
    """Share of pixels that support each of red, yellow and green."""
    r, gr, b = (g.op("Gather", rgb, g.const(i, np.int64), axis=1) for i in range(3))
    high = g.op("Max", r, gr, b)
    delta = g.op("Sub", high, g.op("Min", r, gr, b))
    safe = g.op("Max", delta, g.const(1e-3))
    lit = g.op(
        "Mul",
        g.flag(g.op("GreaterOrEqual", high, g.const(MIN_VALUE))),
        g.flag(g.op("GreaterOrEqual", g.op("Div", delta, g.op("Max", high, g.const(1.0))), g.const(MIN_SATURATION))),
    )

    def sector(a, c, offset):
        return g.op("Add", g.op("Div", g.op("Sub", a, c), safe), g.const(offset))

    hue = g.op(
        "Where",
        g.op("Equal", high, r),
        sector(gr, b, 6.0),
        g.op("Where", g.op("Equal", high, gr), sector(b, r, 2.0), sector(r, gr, 4.0)),
    )
    hue = g.op("Mod", g.op("Mul", hue, g.const(60.0)), g.const(360.0), fmod=1)
    shares = []
    for color in CLASSES[:3]:
        parts = [
            g.op(
                "Mul",
                g.flag(g.op("GreaterOrEqual", hue, g.const(lo))),
                g.flag(g.op("Less", hue, g.const(hi))),
            )
            for lo, hi in HUES[color]
        ]
        mask = parts[0] if len(parts) == 1 else g.op("Add", *parts)
        shares.append(g.op("ReduceMean", g.op("Mul", mask, lit), axes=[1, 2], keepdims=1))
    return g.op("Reshape", g.op("Concat", *shares, axis=1), g.const([1, 3], np.int64))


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


def grouping():
    table = np.zeros((len(SOURCE_LABELS), 4), np.float32)
    for i, label in enumerate(SOURCE_LABELS):
        table[i, CLASSES.index("red" if "red" in label else label)] = 1
    return table


def main(checkpoint, output):
    source = Path(checkpoint).read_bytes()
    if hashlib.sha256(source).hexdigest() != CHECKPOINT_SHA256:
        sys.exit("unexpected checkpoint")
    model = version_converter.convert_version(onnx.load_from_string(source), 13)
    graph = model.graph
    body = list(graph.node)
    g = Graph(graph)

    rgb = g.op("Gather", g.op("Transpose", g.flag("image"), perm=[0, 3, 1, 2]), g.const([2, 1, 0], np.int64), axis=1)
    scale = (1 / np.array(STD)).reshape(1, 3, 1, 1)
    shift = (-np.array(MEAN) / np.array(STD)).reshape(1, 3, 1, 1)
    g.op("Add", g.op("Mul", rgb, g.const(scale)), g.const(shift), out="input")
    g.nodes += body

    grouped = g.op("MatMul", "output", g.const(grouping()))
    supported = g.flag(g.op("GreaterOrEqual", color_shares(g, rgb), g.const(MIN_SHARE)))
    keep = g.op("Concat", supported, g.const([[1.0]]), axis=1)
    kept = g.op("Mul", grouped, keep)
    # Probability of unsupported colors moves to unknown.
    moved = g.op("ReduceSum", g.op("Sub", grouped, kept), g.const([1], np.int64), keepdims=1)
    g.op("Add", kept, g.op("Mul", moved, g.const([[0, 0, 0, 1.0]])), out="probabilities")

    del graph.node[:], graph.input[:], graph.output[:], graph.value_info[:]
    graph.node.extend(g.nodes)
    graph.input.append(helper.make_tensor_value_info("image", TensorProto.UINT8, [1, SIZE, SIZE, 3]))
    graph.output.append(helper.make_tensor_value_info("probabilities", TensorProto.FLOAT, [1, 4]))
    model = store_weights_as_half(model)
    model.ir_version = 8
    model.doc_string = "Autoware traffic_light_classifier (Apache-2.0): red, yellow, green, unknown"
    onnx.checker.check_model(model)
    data = model.SerializeToString()

    # A frame with all three colors keeps every class, so both models must agree.
    sample = np.zeros((1, SIZE, SIZE, 3), np.uint8)
    sample[:, :, :70] = (0, 0, 255)
    sample[:, :, 70:140] = (0, 160, 255)
    sample[:, :, 140:] = (120, 255, 0)
    providers = ["CPUExecutionProvider"]
    actual = onnxruntime.InferenceSession(data, providers=providers).run(None, {"image": sample})[0]
    plain = ((sample[..., ::-1] - np.array(MEAN)) / np.array(STD)).transpose(0, 3, 1, 2).astype(np.float32)
    expected = onnxruntime.InferenceSession(source, providers=providers).run(None, {"input": plain})[0] @ grouping()
    if np.abs(actual - expected).max() > 0.01:
        sys.exit("exported model differs from the checkpoint")
    Path(output).write_bytes(data)


if __name__ == "__main__":
    main(*sys.argv[1:3])
