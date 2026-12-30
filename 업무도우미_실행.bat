@echo off
chcp 65001 > nul
cd /d "%~dp0"
where node > nul 2>&1 || (echo Node.js 가 필요합니다. https://nodejs.org 에서 LTS 버전을 설치하세요. & pause & exit /b 1)
if not exist node_modules\@huggingface\transformers (echo 필요한 프로그램을 설치합니다. 처음 한 번은 몇 분 걸립니다... & call npm install --omit=dev)
start "" http://localhost:3939
node server\index.js
pause
