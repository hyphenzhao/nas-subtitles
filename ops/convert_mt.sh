#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1 HF_HUB_OFFLINE=1 MKL_NUM_THREADS=2
.build/convert/bin/ct2-transformers-converter --model .build/marian --output_dir .build/mt --quantization float16
cp .build/marian/source.spm .build/marian/target.spm .build/marian/vocab.json .build/marian/README.md .build/mt/
