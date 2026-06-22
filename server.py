#!/usr/bin/env python3
# ローカル確認用の静的サーバー。
# iCloudフォルダのサンドボックス権限で os.getcwd() が失敗するのを避けるため、
# 配信ディレクトリを絶対パスで明示し、directory 引数でハンドラに渡す。
import functools
import http.server
import socketserver

DIRECTORY = "/Users/yamamotosohei/Library/Mobile Documents/com~apple~CloudDocs/Claude_Code/walking_app_pwa"
PORT = 8080

Handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIRECTORY)

class Server(socketserver.TCPServer):
    allow_reuse_address = True

with Server(("127.0.0.1", PORT), Handler) as httpd:
    print(f"serving {DIRECTORY} at http://127.0.0.1:{PORT}")
    httpd.serve_forever()
