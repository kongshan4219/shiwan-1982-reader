@echo off
chcp 65001 >nul
echo 正在启动《十万个为什么（1982年版·14册全集）》Web 阅读器...
echo 打开浏览器访问：http://localhost:8080
python -m http.server 8080
