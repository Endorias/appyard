#!/bin/sh
# Pipeline step 2: put the layer on top of the base image and push the result to the registry.
# No Docker daemon and no Dockerfile are involved, so the app cannot influence how it is packaged.
set -eu
crane append --insecure -b registry:5000/base:latest -f /work/layer.tar -t "registry:5000/app-$APP_ID:$COMMIT"
