#!/usr/bin/env bash
set -e
echo "正在启动《十万个为什么（1982年版·14册全集）》Web 阅读器..."
echo "打开浏览器访问：http://localhost:8080"
python3 -m http.server 8080
