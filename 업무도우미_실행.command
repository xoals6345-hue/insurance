#!/bin/bash
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then echo "Node.js 가 필요합니다. https://nodejs.org 에서 LTS 버전을 설치하세요."; read -r; exit 1; fi
[ -d node_modules/@huggingface/transformers ] || { echo "필요한 프로그램을 설치합니다. 처음 한 번은 몇 분 걸립니다..."; npm install --omit=dev; }
(sleep 1; open http://localhost:3939) &
node server/index.js
