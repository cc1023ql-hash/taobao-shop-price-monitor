@echo off
chcp 65001 >nul
echo 正在启动「淘宝价格雷达」本地数据与熔断服务...
start "" http://127.0.0.1:18900/
node "%~dp0server\server.mjs"
pause
