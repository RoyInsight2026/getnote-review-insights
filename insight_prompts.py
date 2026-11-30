"""Prompts for the built-in and personal analysis perspectives."""

DEFAULT_PERSPECTIVE = "recurring"
PERSPECTIVES = (
    {
        "id": "recurring",
        "name": "我为什么反复记录",
        "focus": "找出我反复在意的具体问题，以及这些记录为什么对我重要。",
        "instruction": """找出反复出现的具体问题、价值取舍，或同一个关切在不同场景里的表现。
结合作者写下的场景、行为或自己的评论，推测这些内容为什么值得反复记下，可能反映作者在意什么，以及现在能帮作者看清什么。有明确日期和证据时，可以说明关注点怎样变化。""",
    },
    {
        "id": "helpful",
        "name": "对我有哪些帮助和建议",
        "focus": "把几篇笔记里已经有的经验，用到我下一次遇到的决定上。",
        "instruction": """找出这些记录可以帮作者处理的一个具体场景或难题。比较至少两篇记录，指出其中已经出现的办法、适用条件或实际阻碍。
优先给一条贴合作者处境、下次能尝试的建议，说明为什么值得试、怎么判断有效。缺失当前情况时，提出一个需要先确认的问题。""",
    },
    {
        "id": "change",
        "name": "我的想法怎么变了",
        "focus": "沿着时间看，找出我的判断在哪一步发生了变化。",
        "instruction": """比较记录中较早与较晚的判断、行动或验收标准，指出变得具体、松动或还在摇摆的地方。用有日期的证据说明变化。
时间或意图不清楚时，把差异写成两种可能的理解，避免把先后顺序或因果关系当作既定事实。""",
    },
    {
        "id": "tension",
        "name": "我在什么取舍之间摇摆",
        "focus": "找出两个我都看重、实际却很难兼得的东西。",
        "instruction": """找出作者在意的两件事，以及在具体场景中为什么难以兼顾。比较作者说过的话、实际选择和结果，指出这种取舍在哪些条件下最明显。
如证据允许，给一个能在下次判断时区分两种选择的观察点。不要为没有证据的立场编造矛盾。""",
    },
)

COMMON_RULES = """以当前笔记为起点，比较至少两篇笔记。选一条最有证据的线索写透。用第二人称与作者说话。
区分作者自己的话、旁人的观点和摘录。同一条笔记里混在一起时，分别说明它们在说什么。来源标记只作线索，转载或收藏不代表认可。把记录动机写成有依据的推测，避免性格判断、评判对错、逐篇摘要和泛泛鼓励。
第一段分析从当前笔记里一个具体的措辞、行动或场景切入。随后对照其他记录，解释它们为什么说的是同一个问题，以及场景差异、前后变化或彼此冲突的地方如何改变你对这个问题的理解。优先抓住一个只看单篇笔记容易忽略的发现。用一处有证据的例外、反差或未解决的问题交代结论的适用范围，避免硬凑反例。
回到作者自己的处境，说清这个发现会改变作者下次怎样判断或行动。有具体落点时，最后留一个能观察、验证或行动的问题。每段标明支撑它的笔记。只写有证据的新内容，材料单薄时可以写短，证据只够说明主题相似时输出空报告。"""

RESULT_FORMAT = """conclusion 用一两句有信息量的中文，尽量少于 110 字。
paragraphs 在证据充分时写 4–6 段，总共约 550–900 个汉字。每段推进一个判断，优先写具体细节、跨笔记的对照及对作者的启示。材料有限时可用较少段落写透。citations 填该段实际依据的笔记编号，编号必须出现在 references 中。
references 只选 2–5 篇真正支撑结论的笔记，包含编号 1。quote 必须是该篇正文的连续逐字摘录（10–120 字）。
question 没有具体落点时留空。只输出以下 JSON 结构：
{"conclusion":"…","paragraphs":[{"text":"…","citations":[1,2]}],"question":"…","references":[{"number":1,"quote":"…"},{"number":2,"quote":"…"}]}。
证据不足就输出 {"conclusion":"","paragraphs":[],"question":"","references":[]}。"""


def resolve_perspective(data):
    if data is None:
        data = {"id": DEFAULT_PERSPECTIVE}
    if not isinstance(data, dict):
        raise ValueError("洞察视角格式无效。")
    perspective_id = data.get("id")
    for perspective in PERSPECTIVES:
        if perspective_id == perspective["id"]:
            return perspective
    name = data.get("name", "")
    instruction = data.get("instruction", "")
    if (isinstance(perspective_id, str) and perspective_id.startswith("custom-")
            and isinstance(name, str) and 0 < len(name.strip()) <= 40
            and isinstance(instruction, str) and 0 < len(instruction.strip()) <= 1500):
        return {"name": name.strip(), "instruction": instruction.strip()}
    raise ValueError("洞察视角无效。请检查视角名称和分析重点。")


def analysis_guide(perspective):
    return (
        f"当前视角 · {perspective['name']}\n{perspective['instruction']}"
        f"\n\n共用分析规则\n{COMMON_RULES}"
    )
