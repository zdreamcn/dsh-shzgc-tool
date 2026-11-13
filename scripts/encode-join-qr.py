"""把 assets/ima-join-qr.png 转成 src/client/join-qr-data.ts。

要换二维码：
  1. 把新图覆盖到 assets/ima-join-qr.png
  2. 在仓库根目录执行 python scripts/encode-join-qr.py
  3. 重新构建
"""
import base64
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
image = ROOT / "assets" / "ima-join-qr.png"
target = ROOT / "src" / "client" / "join-qr-data.ts"

data = base64.b64encode(image.read_bytes()).decode()
text = target.read_text(encoding="utf-8")
start = text.index("data:image/png;base64,")
end = text.index("'", start)
text = text[:start] + "data:image/png;base64," + data + text[end:]
target.write_text(text, encoding="utf-8")
print(f"已更新 {target}（base64 {len(data)} 字符）")
