const directoryRules = [
  ["亲子与家庭", "教育与陪伴", /亲子|育儿|教育|陪伴/],
  ["阅读与知识管理", "读书与学习", /读书|书摘|阅读|知识/],
  ["工作与项目", "职业与协作", /工作|项目|会议|产品/],
  ["生活与健康", "日常记录", /运动|散步|健康|睡眠/],
  ["个人成长", "复盘与思考", /反思|习惯/],
];

const unmatchedPath = ["未归类", "待整理"];

function pathForTag(tag, overrides) {
  if (Object.hasOwn(overrides, tag)) return overrides[tag];
  if (/^(flomo|真实记录|外部参考|AI链接笔记|录音卡笔记|录音笔记|逐字稿|AI协助整理)$/i.test(tag)) {
    return ["来源与记录类型", "来源与采集"];
  }
  if (/^读书笔记(?:\/|$)/.test(tag)) return ["阅读与知识管理", "读书与课程"];
  if (/知识管理|卡片笔记|知识块/.test(tag)) return ["阅读与知识管理", "笔记与知识管理"];
  if (/复盘/.test(tag)) return ["工作与项目", "职业与协作"];
  const rule = directoryRules.find(([, , pattern]) => pattern.test(tag));
  return rule ? rule.slice(0, 2) : unmatchedPath;
}

function buildDirectory(tags, overrides) {
  const roots = new Map();
  for (const [tag, count] of tags) {
    const [level1, level2] = pathForTag(tag, overrides);
    if (!roots.has(level1)) roots.set(level1, new Map());
    const branches = roots.get(level1);
    if (!branches.has(level2)) branches.set(level2, []);
    branches.get(level2).push({ tag, count });
  }
  const tree = [...roots].map(([name, branches]) => ({
    name, key: JSON.stringify([name]),
    children: [...branches].map(([child, tags]) => ({
      name: child, key: JSON.stringify([name, child]), tags, count: null,
    })).sort((a, b) => a.name.localeCompare(b.name, "zh-CN")),
    count: null,
  }));
  const order = [...new Set(directoryRules.map(([name]) => name))];
  const rank = name => name === unmatchedPath[0] ? 99 : order.includes(name) ? order.indexOf(name) : 98;
  return tree.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, "zh-CN"));
}

function directoryGroups(tree) {
  return tree.flatMap(root => [
    { node: root, tags: root.children.flatMap(branch => branch.tags.map(item => item.tag)) },
    ...root.children.map(branch => ({ node: branch, tags: branch.tags.map(item => item.tag) })),
  ]);
}
