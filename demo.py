"""Run the self-contained, read-only demo on localhost."""
import json
from datetime import datetime, timedelta
from http.server import ThreadingHTTPServer

import server

EXAMPLES = [
    ("阳台薄荷叶变小了", "换盆后新叶颜色更浅。先只调整日照，隔一周记录叶子数量，再决定要不要换土。", ["园艺", "观察"]),
    ("记录浇水时的天气", "同一盆薄荷在阴天和晴天的干燥速度不同。下次在表格里加一列天气。", ["园艺", "观察"]),
    ("读书会的索引卡片", "给每本书留一张索引卡，正面是书名，背面记两个互相矛盾的观点和页码。", ["读书笔记", "复盘"]),
    ("把会议决定写成一次试验", "开完会，把下周要验证的那件事单独写一行，并约好什么时候回来看看结果。", ["工作复盘", "会议"]),
    ("跑步时试用两种配速", "第一个五分钟放慢后，最后一公里还能稳定呼吸。下周在路程相同的情况下再试一次。", ["运动", "观察"]),
    ("第二次播种没有出芽", "把播种当天的温度写下来。以后比较发芽结果时，日期和温度要对着看。", ["园艺", "生活记录"]),
    ("给明天的自己留一个开头", "把零散想法列成三条，最后标记一条明天可以从哪里接着做。", ["工作复盘", "习惯"]),
    ("借书期限写进卡片", "序言里提到的另一册仍在图书馆。下次借书前先查这张索引卡。", ["读书笔记", "学习计划"]),
]

READ_ONLY_POST = {
    "/api/group-counts", "/api/browse", "/api/review", "/api/review/count",
    "/api/review/resume", "/api/insight-guide",
}


class DemoHandler(server.Handler):
    def do_GET(self):
        if self.path == "/" and self.allowed():
            html = (server.ROOT / "index.html").read_text(encoding="utf-8")
            html = html.replace("<main>", '<main><p class="muted">示例模式 · 合成笔记</p>', 1)
            start = html.index("<p>会将")
            end = html.index("</p>", start)
            html = html[:start] + "<p>这一模式会显示内置的示例报告。" + html[end:]
            html = html.replace("确认发送并生成", "查看示例报告")
            return self.send_data(html.encode(), mime="text/html; charset=utf-8")
        super().do_GET()

    def do_POST(self):
        if not self.allowed():
            return self.send_data({"error": "请求来源不受支持。"}, 403)
        if self.path in READ_ONLY_POST:
            return super().do_POST()
        if self.path == "/api/insight":
            try:
                size = int(self.headers.get("Content-Length", 0))
                if not 0 < size <= 65536:
                    raise ValueError
                payload = json.loads(self.rfile.read(size))
                items = list(server.notes.values())
                candidates = server.insight_candidates(payload, items)
            except (ValueError, TypeError, KeyError, AttributeError):
                return self.send_data({"error": "请选择一条示例笔记。"}, 400)
            if len(candidates) < 2:
                return self.send_data({"conclusion": "", "references": []})
            return self.send_data({
                "conclusion": "示例洞察｜回顾时，把值得继续的问题留给下一次。",
                "paragraphs": [
                    {"text": "从两条记录里各找一个具体细节。它可能是一句原话，也可能是你当时做的一个选择。", "citations": [1, 2]},
                    {"text": "把这些细节并排放好，再决定下一次要观察什么。这里用合成笔记演示报告和引用的排版。", "citations": [2]},
                ],
                "question": "下一次碰到类似情形，我想多观察什么？",
                "references": [
                    {**server.public_note(note), "number": number, "quote": note["body"]}
                    for number, note in enumerate(candidates[:2], 1)
                ],
            })
        return self.send_data({"error": "示例模式只读。"}, 405)


def main():
    today = datetime.now(server.BEIJING).date()
    for index, (title, body, tags) in enumerate(EXAMPLES, 1):
        key = str(index)
        created = (today - timedelta(days=index * 3)).isoformat()
        server.notes[key] = {
            "id": key, "title": title, "body": body, "created": created, "updated": created,
            "type": "plain_text", "tags": tags, "url": "",
        }
    server.PORT = 8768
    server.sync_state.update(phase="ready", error="")
    server.note_detail = lambda key, _: server.notes[key]
    server.list_reports = lambda _: {"items": [], "next": None}
    server.get_report = lambda _: None
    with ThreadingHTTPServer(("127.0.0.1", server.PORT), DemoHandler) as demo:
        print("示例站 http://127.0.0.1:8768/", flush=True)
        demo.serve_forever()


if __name__ == "__main__":
    main()
