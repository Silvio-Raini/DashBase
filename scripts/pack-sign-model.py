#!/usr/bin/env python3
"""Packs the traffic sign and light detector into server/models/analysis/.

Needs numpy, onnx and onnxruntime. Source and license: server/models/analysis/NOTICE.

    curl -LO https://huggingface.co/tinylens/traffic-sign-light-detector-small/resolve/9b97ca091ee62b5c0b28d5377a4569477aac633e/onnx/model.onnx
    python3 scripts/pack-sign-model.py model.onnx server/models/analysis/traffic-signs.onnx
"""

import hashlib
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime
from onnx import TensorProto, helper, numpy_helper

SOURCE_SHA256 = "47624161233b880431d1de108f89f254c6aac6bedfd06fdca60c2d3ebedc4fa5"


def store_weights_as_half(model):
    """Halves the file. The runtime folds the casts away and computes in float32."""
    graph = model.graph
    casts = []
    for weight in list(graph.initializer):
        if weight.data_type != TensorProto.FLOAT or np.prod(weight.dims) < 1024:
            continue
        values = numpy_helper.to_array(weight)
        if np.abs(values).max() > 60000:
            continue
        name = weight.name
        half = numpy_helper.from_array(values.astype(np.float16), f"{name}_half")
        graph.initializer.remove(weight)
        graph.initializer.append(half)
        casts.append(helper.make_node("Cast", [half.name], [name], to=TensorProto.FLOAT))
    nodes = casts + list(graph.node)
    del graph.node[:]
    graph.node.extend(nodes)
    return model


def main(source, output):
    original = Path(source).read_bytes()
    if hashlib.sha256(original).hexdigest() != SOURCE_SHA256:
        sys.exit("unexpected model")
    model = store_weights_as_half(onnx.load_from_string(original))
    model.doc_string = "tinylens/traffic-sign-light-detector-small (Apache-2.0)"
    onnx.checker.check_model(model)
    data = model.SerializeToString()
    sample = {"pixel_values": np.random.default_rng(0).random((1, 3, 640, 640), dtype=np.float32)}
    before = onnxruntime.InferenceSession(original).run(["scores"], sample)[0]
    after = onnxruntime.InferenceSession(data).run(["scores"], sample)[0]
    if abs(float(before.max()) - float(after.max())) > 0.02:
        sys.exit("packed model differs from the source")
    Path(output).write_bytes(data)


if __name__ == "__main__":
    main(*sys.argv[1:3])
