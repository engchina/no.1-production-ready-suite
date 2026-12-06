# 既存環境の更新手順（#310 compose の project 名の固定と parser image の作り直し）

#310 は Docker Compose の環境向けの変更（compose の project 名を `production-ready-rag` に固定し、parser-docling /
parser-unstructured の cv2 を headless 版の `opencv-python-headless` にして image を作り直す）だった。#286 以降は Docker を
使わないため、この手順は不要。旧 project（`no1-production-ready-rag` / `rag`）のコンテナ・volume・image が残っている環境は、
「[既存環境の更新手順（#286）](./286-docker-compose-to-native.md)」の「ローカル」の手順で消す。
cv2 の headless 版は各サービスの `uv.lock` に固定されている（venv を作れば反映される）。
