const byId = id => document.getElementById(id);
const create = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const store = {
  read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  },
  write(key, data) { localStorage.setItem(key, JSON.stringify(data)); },
};
let mode = "review";
let settings = store.read("review-settings", { include: [], exclude: [], count: 8 });
let recentlySeen = store.read("review-seen", {});
let batch = [];
let index = 0;
let reviewComplete = false;
let savedReview = store.read("review-session", null);
let hasReviewBatch = false;
let reviewCategory = savedReview?.category || null;
let skippedCard;
let undoTimer;
let countLoaded = 0;
let browseListing;
let browseScope = { key: "all", names: [], filters: {} };
const browseSort = byId("browse-order");
let directory = [];
const initialGroups = [
  JSON.stringify(["亲子与家庭"]),
  JSON.stringify(["亲子与家庭", "教育与陪伴"]),
];
const expandedGroups = new Set(initialGroups);
const reviewExpanded = new Set(initialGroups);
const browseVisibleLeaves = new Set();
const reviewVisibleLeaves = new Set();
const organizeExpanded = new Set();
const organizeVisibleLeaves = new Set();
let directoryToken = 0;
let overrides = store.read("tag-directory-overrides", {});
let pickerPurpose = "review";
let pickerMode = "include";
let pickerLimit = 90;
let pickerCountTimer;
let pickerCountToken = 0;
let draft;
const picker = byId("tag-picker");
let currentStatus;
let appliedFilters = {};
let noteRequest = 0;
let browsePreview;
const mainPreview = { dialog: byId("preview"), panel: byId("preview-note"), actions: byId("preview-actions"), request: 0 };
let nestedPreview;
let viewRequest = 0;
const organize = byId("organize-panel");
const inlineReviewEditor = matchMedia("(min-width: 601px)");
const desktopReview = matchMedia("(min-width: 801px)");
let reviewInsightOpen = false;
let currentDetail;
let currentDetailError = "";
let editingNote = false;
let editingTags = false;
let tagDraft;
let pendingTagChange;
let changingNote = false;
let statusTimer;
let trashTarget;
const trashConfirm = byId("trash-confirm");
const tagConfirm = byId("tag-confirm");
let generationKey = null;
let pendingInsight = null;
const modelConsent = byId("model-consent");
const insightDialog = byId("insight-dialog");
const insightDialogBody = byId("insight-dialog-body");
let insightDialogRequest = 0;
let historyNext = null;
let historyScroll = 0;
let historyTrigger;
const insights = new Map();
const perspectiveEditor = byId("perspective-editor");
const perspectiveSelect = byId("perspective-select");
const perspectiveSettings = store.read("insight-perspectives", { defaultId: null, custom: [] });
let systemPerspectives = [];
let activePerspective;
let editedPerspectiveId;

async function api(path, data) {
  const result = await fetch("/api/" + path, data === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  const value = await result.json();
  if (!result.ok) throw new Error(value.error || "请求失败。");
  return value;
}

function tagsUnder(key) {
  const [rootName, branchName] = JSON.parse(key);
  const root = directory.find(node => node.name === rootName);
  const branches = branchName ? root?.children.filter(node => node.name === branchName) : root?.children;
  return (branches || []).flatMap(branch => branch.tags.map(item => item.tag));
}

const scopeLabels = (tags, paths) => [...tags, ...(paths || []).map(key => JSON.parse(key).join(" / "))];

function matchAnyIncludedTag({ include = [], include_groups: groups = [], ...filters }) {
  if (!include.length && !groups.length) return filters;
  return { ...filters, any_tags: [...new Set([...include, ...groups.flat()])] };
}

function reviewDateFilters({ timeRange, startDate, endDate }) {
  if (timeRange === "custom") return { created_from: startDate, created_to: endDate };
  if (!["1", "3", "6", "12"].includes(timeRange)) return {};
  const today = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const [year, month, day] = today.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 - Number(timeRange), 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, lastDay));
  return { created_from: first.toISOString().slice(0, 10), created_to: today };
}

function reviewFilters(values = settings) {
  const dates = reviewDateFilters(values);
  if (values.untagged) return { ...dates, untagged: true };
  return matchAnyIncludedTag({
    ...dates,
    include: [...values.include],
    include_groups: [...(values.includePaths || [])].map(tagsUnder),
    exclude: [...new Set([...values.exclude, ...[...(values.excludePaths || [])].flatMap(tagsUnder)])],
  });
}

function categoryFilters(scope) {
  if (scope.filters.untagged || scope.filters.include || scope.key === "all") return scope.filters;
  return { any_tags: tagsUnder(scope.key) };
}

function renderReviewScope() {
  const { timeRange, startDate, endDate } = settings;
  const summary = byId("review-scope");
  const timeLabel = timeRange === "custom" ? startDate + " 至 " + endDate
    : timeRange !== "all" && Array.from(byId("picker-time-range").options).find(option => option.value === timeRange)?.text;
  byId("review-reset-scope").hidden = !reviewCategory;
  if (reviewCategory) {
    summary.textContent = summary.title = ["本次分类", reviewCategory.names.join(" / "), timeLabel].filter(Boolean).join(" · ");
    return;
  }
  const include = scopeLabels(settings.include, settings.includePaths);
  const exclude = scopeLabels(settings.exclude, settings.excludePaths);
  const parts = timeLabel ? [timeLabel] : [];
  if (settings.untagged) parts.push("只看无标签笔记");
  else {
    if (include.length) parts.push((include.length === 1 ? "包含 " : "包含任一 ") + include.join("、"));
    if (exclude.length) parts.push("排除 " + exclude.join("、"));
  }
  summary.textContent = summary.title = parts.join(" · ") || "全部笔记 · 未设置标签限制";
}

function showMessage(text = "") {
  const message = byId("message");
  const undo = byId("undo-skip");
  const undoAvailable = Boolean(skippedCard && mode === "review");
  const undoInFooter = undoAvailable && inlineReviewEditor.matches && Boolean(batch[index]);
  message.textContent = text;
  const anchor = undoInFooter ? byId("quick-skip") : message;
  if (anchor.nextElementSibling !== undo) anchor.after(undo);
  undo.hidden = !undoAvailable;
  byId("review-notice").hidden = !text && (!undoAvailable || undoInFooter);
}

function rememberReview() {
  store.write("review-session", {
    ids: batch.map(card => card.id),
    current: batch[index]?.id,
    index,
    complete: reviewComplete,
    scope: appliedFilters,
    category: reviewCategory,
  });
}

async function restoreReview() {
  const session = savedReview;
  const token = ++viewRequest;
  const result = await api("review/resume", { ids: session.ids });
  if (viewRequest !== token || mode !== "review") return;
  savedReview = null;
  batch = result.items;
  const current = batch.findIndex(card => card.id === session.current);
  index = current >= 0 ? current : Math.min(session.index || 0, Math.max(0, batch.length - 1));
  appliedFilters = matchAnyIncludedTag(session.scope || {});
  reviewComplete = Boolean(session.complete);
  renderCard();
}

function clearSkipUndo() {
  clearTimeout(undoTimer);
  skippedCard = null;
  showMessage();
}

function originalLink(note) {
  const link = create("a", "在得到大脑打开 ↗");
  link.href = note.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function renderXiaobuButton() {
  byId("xiaobu-open").disabled = !batch[index]?.url;
}

function openXiaobu(note) {
  const noteURL = note?.url;
  const url = noteURL || "https://www.biji.com/";
  const dialog = byId("xiaobu-dialog");
  const frame = byId("xiaobu-frame");
  const external = byId("xiaobu-external");
  const noteLabel = byId("xiaobu-note");
  const general = byId("xiaobu-general");
  byId("xiaobu-title").textContent = noteURL ? "小步聊这条笔记" : "小步对话";
  noteLabel.textContent = noteURL ? note.title : "";
  noteLabel.hidden = !noteURL;
  general.hidden = !noteURL;
  external.href = url;
  external.textContent = noteURL ? "在新标签页打开笔记 ↗" : "在官方网页登录 ↗";
  byId("xiaobu-message").textContent = noteURL
    ? "在官方笔记详情里打开小步。页内登录受限时，可在新标签页打开这条笔记。"
    : "登录得到大脑后，进入「小步 AI」。";
  if (noteURL || frame.getAttribute("src") !== url) frame.src = url;
  if (!dialog.open) dialog.showModal();
  else external.focus();
}

function noteMeta(note) {
  const meta = create("div", "", "meta");
  meta.append(create("time", note.created.slice(0, 10)));
  for (const tag of note.tags) meta.append(create("span", tag, "chip"));
  return meta;
}

function removeRepeatedHeading(container, title) {
  const heading = container.firstElementChild;
  const titleText = text => text.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (heading?.matches("h1, h2, h3, h4, h5, h6") && titleText(heading.textContent) === titleText(title)) {
    heading.remove();
  }
}

function browseSummary(note) {
  const preview = create("div");
  renderNoteMarkdown(preview, note.preview);
  removeRepeatedHeading(preview, note.title);
  return Array.from(preview.childNodes, node => node.textContent).join(" ").replace(/\s+/g, " ").trim();
}

function noteBody(note) {
  const body = create("div", "", "note-body markdown");
  body.tabIndex = 0;
  renderNoteMarkdown(body, note.body || "这条笔记暂无可显示的正文。");
  removeRepeatedHeading(body, note.title);
  for (const [label, text] of [["录音转写", note.transcript], ["链接原文", note.source_text]]) {
    if (!text || text === note.body) continue;
    const section = create("details", "", "note-extra");
    const textBody = create("div");
    let rendered = false;
    section.addEventListener("toggle", () => {
      if (section.open && !rendered) {
        renderNoteMarkdown(textBody, text);
        rendered = true;
      }
    });
    section.append(create("summary", label), textBody);
    body.append(section);
  }
  const attachments = (note.attachments || []).filter(item => webLink(item.url));
  if (attachments.length) {
    const list = create("ul");
    for (const item of attachments) {
      const row = create("li");
      row.append(externalMarkdownLink(item.url, item.title));
      list.append(row);
    }
    body.append(create("h3", "附件"), list);
  }
  if (note.list_fallback) body.append(create("p", "详情暂时无法读取，当前显示同步时保存的内容。", "muted"));
  return body;
}

function displayNote(container, note) {
  container.replaceChildren(noteMeta(note), create("h2", note.title), noteBody(note));
}

function renderPreviewActions(actions, note) {
  actions.replaceChildren();
  if (!note?.url) return;
  const chat = create("button", "小步聊这条", "text-button");
  chat.setAttribute("aria-haspopup", "dialog");
  chat.addEventListener("click", () => openXiaobu(note));
  actions.append(originalLink(note), chat);
}

function referencePreview() {
  if (nestedPreview) return nestedPreview;
  const dialog = create("dialog", "", "note-preview");
  dialog.setAttribute("aria-label", "参考笔记预览");
  const toolbar = create("div", "", "preview-toolbar");
  const actions = create("div", "", "preview-note-actions");
  const close = create("button", "关闭");
  close.autofocus = true;
  close.addEventListener("click", () => dialog.close());
  const panel = create("article", "", "preview-note-content");
  toolbar.append(actions, close);
  dialog.append(toolbar, panel);
  document.body.append(dialog);
  nestedPreview = { dialog, panel, actions, request: 0 };
  return nestedPreview;
}

function showPreview(id, reference) {
  const view = reference && mainPreview.dialog.open ? referencePreview() : mainPreview;
  if (reference && view === mainPreview) browsePreview = null;
  const { dialog, panel, actions } = view;
  const request = ++view.request;
  const card = view === mainPreview && browsePreview?.listing.items[browsePreview.index];
  panel.replaceChildren(create("p", "正在读取笔记…"));
  panel.scrollTop = 0;
  renderPreviewActions(actions, reference || card);
  if (view === mainPreview) renderBrowsePreviewControls();
  if (!dialog.open) dialog.showModal();
  api("note/" + encodeURIComponent(id))
    .then(note => {
      if (!dialog.open || request !== view.request) return;
      displayNote(panel, note);
      renderPreviewActions(actions, note);
    })
    .catch(error => {
      if (!dialog.open || request !== view.request) return;
      panel.replaceChildren(create("p", error.message));
      if (reference || card) panel.append(create("h2", (reference || card).title), create("p", reference?.quote || card?.preview));
    });
}

function insightKey(note = batch[index], filters = appliedFilters) {
  return JSON.stringify([note?.id, filters, activePerspective?.id, activePerspective?.name, activePerspective?.instruction]);
}

function previewInsightTarget() {
  if (!browsePreview) return null;
  const { query, ...filters } = browsePreview.listing.filters;
  const note = browsePreview.listing.items[browsePreview.index];
  return { note, filters, key: insightKey(note, filters) };
}

function renderBrowsePreviewControls() {
  const session = browsePreview;
  byId("preview-pagination").hidden = !session;
  byId("preview-insight").hidden = !session;
  if (!session) {
    byId("preview-insight-status").hidden = true;
    return;
  }
  const { listing, index: position, loading, error } = session;
  byId("preview-previous").disabled = loading || position === 0;
  byId("preview-next").disabled = loading || (position >= listing.items.length - 1 && listing.offset >= listing.total);
  byId("preview-position").textContent = loading ? "正在加载…" : error || ((position + 1) + " / " + listing.total);
  const { key } = previewInsightTarget();
  const result = insights.get(key);
  const action = byId("preview-insight");
  action.textContent = key === generationKey ? "生成洞察中…" : "洞察";
  action.disabled = !activePerspective || Boolean(generationKey && !result?.conclusion);
  const status = byId("preview-insight-status");
  status.textContent = result?.message || "";
  status.hidden = !status.textContent;
}

async function moveBrowsePreview(direction) {
  const session = browsePreview;
  if (!session || session.loading) return;
  const { listing } = session;
  const position = session.index + direction;
  if (position < 0) return;
  if (position >= listing.items.length && listing.offset < listing.total) {
    session.loading = true;
    renderBrowsePreviewControls();
    if (listing === browseListing) await loadView(true);
    if (browsePreview !== session || !mainPreview.dialog.open) return;
    session.loading = false;
  }
  if (!listing.items[position]) {
    session.error = "下一张暂未加载";
    renderBrowsePreviewControls();
    return;
  }
  session.index = position;
  session.error = "";
  showPreview(listing.items[position].id);
}

function renderPerspectiveSelect() {
  const lists = [["预设视角", systemPerspectives], ["我的视角", perspectiveSettings.custom]];
  const groups = lists.filter(([, items]) => items.length).map(([name, items]) => {
    const group = create("optgroup");
    group.label = name;
    for (const view of items) {
      const label = view.name + (view.id === perspectiveSettings.defaultId ? "（默认）" : "");
      const option = create("option", label);
      option.value = view.id;
      group.append(option);
    }
    return group;
  });
  perspectiveSelect.replaceChildren(...groups);
  perspectiveSelect.disabled = !activePerspective;
  if (activePerspective) perspectiveSelect.value = activePerspective.id;
  byId("perspective-edit").disabled = !activePerspective;
  byId("perspective-edit").textContent = activePerspective?.id.startsWith("custom-") ? "编辑视角" : "自定义视角";
  const isDefault = activePerspective?.id === perspectiveSettings.defaultId;
  byId("perspective-default").hidden = !activePerspective || isDefault;
  byId("insight-guide").disabled = !activePerspective;
  renderInsight();
}

async function loadPerspectives() {
  try {
    const result = await api("insight-perspectives");
    systemPerspectives = result.items;
    const all = [...systemPerspectives, ...perspectiveSettings.custom];
    activePerspective = all.find(view => view.id === perspectiveSettings.defaultId)
      || systemPerspectives.find(view => view.id === result.default_id);
    perspectiveSettings.defaultId = activePerspective.id;
    renderPerspectiveSelect();
  } catch (error) {
    perspectiveSelect.options[0].textContent = "视角暂时无法加载";
    byId("insight-body").replaceChildren(create("p", error.message, "muted"));
  }
}

function storePerspectives() {
  store.write("insight-perspectives", perspectiveSettings);
  renderPerspectiveSelect();
}

function openPerspectiveEditor() {
  const custom = perspectiveSettings.custom.find(view => view.id === activePerspective?.id);
  editedPerspectiveId = custom?.id;
  byId("perspective-editor-title").textContent = custom ? "编辑视角" : "新建自定义视角";
  byId("perspective-name").value = custom?.name || "";
  byId("perspective-instruction").value = custom?.instruction || "";
  byId("perspective-name").setCustomValidity("");
  byId("perspective-instruction").setCustomValidity("");
  byId("perspective-save-default").checked = false;
  byId("perspective-copy").hidden = !custom;
  perspectiveEditor.showModal();
}

function insightReferences(entries) {
  const list = create("ul", "", "references");
  for (const reference of entries) {
    const item = create("li", "", "reference");
    const link = create("button", reference.number ? "[" + reference.number + "] " + reference.title : reference.title);
    link.addEventListener("click", () => showPreview(reference.id, reference));
    item.append(link, create("p", "“" + reference.quote + "”"));
    list.append(item);
  }
  return list;
}

function formatInsightDate(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit", day: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(new Date(value));
}

function openInsightReport(result, fromHistory = false) {
  ++insightDialogRequest;
  const report = byId("insight-report");
  byId("insight-guide-text").hidden = byId("insight-history").hidden = true;
  byId("insight-history-back").hidden = !fromHistory;
  byId("insight-dialog-title").textContent = "洞察报告";
  byId("insight-dialog-message").textContent = [result.note_title, result.perspectiveName, formatInsightDate(result.created_at)]
    .filter(Boolean).join(" · ");
  fillInsightReport(report, byId("insight-dialog-tools"), result);
  report.hidden = false;
  if (!insightDialog.open) insightDialog.showModal();
  insightDialogBody.scrollTop = 0;
  if (fromHistory) byId("insight-history-back").focus({ preventScroll: true });
}

function insightReportText(result) {
  const heading = result.note_title ? "洞察｜" + result.note_title : "洞察报告";
  const metadata = [result.perspectiveName, formatInsightDate(result.created_at)].filter(Boolean).join(" · ");
  const paragraphs = (result.paragraphs || []).map(({ text, citations }) =>
    text + (citations?.length ? " " + citations.map(number => "[" + number + "]").join(" ") : ""));
  const sources = result.references.map((reference, index) =>
    ["[" + (reference.number ?? index + 1) + "] " + reference.title, "“" + reference.quote + "”", reference.url]
      .filter(Boolean).join("\n"));
  return [heading, metadata, result.conclusion, ...paragraphs,
    result.question && "值得再问一句\n" + result.question,
    sources.length && "参考笔记\n\n" + sources.join("\n\n"),
  ].filter(Boolean).join("\n\n");
}

async function copyInsightReport(button, status, result) {
  const text = insightReportText(result);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const buffer = create("textarea");
    buffer.value = text;
    buffer.readOnly = true;
    buffer.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
    button.parentElement.append(buffer);
    let copied = false;
    try {
      buffer.select();
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    } finally {
      buffer.remove();
      button.focus({ preventScroll: true });
    }
    if (!copied) {
      status.textContent = "复制失败，可选择报告文字手动复制。";
      return;
    }
  }
  status.textContent = "已复制全文";
}

function fillInsightReport(report, tools, result) {
  const byNumber = new Map(result.references.map(reference => [reference.number, reference]));
  const copy = create("button", "复制全文", "text-button");
  copy.type = "button";
  const status = create("span", "", "muted");
  status.setAttribute("role", "status");
  copy.addEventListener("click", () => copyInsightReport(copy, status, result));
  tools.replaceChildren(status, copy);
  tools.hidden = false;
  report.replaceChildren(create("p", result.conclusion, "report-conclusion"));
  for (const { text, citations } of result.paragraphs || []) {
    const paragraph = create("p", text);
    for (const number of citations) {
      const reference = byNumber.get(number);
      if (!reference) continue;
      const link = create("button", String(number), "report-citation");
      link.title = reference.title;
      link.setAttribute("aria-label", "打开参考笔记 " + number + "：" + reference.title);
      link.addEventListener("click", () => showPreview(reference.id, reference));
      paragraph.append(" ", link);
    }
    report.append(paragraph);
  }
  if (result.question) {
    const question = create("section", "", "report-question");
    question.append(create("h3", "值得再问一句"), create("p", result.question));
    report.append(question);
  }
  report.append(create("h3", "参考笔记"), insightReferences(result.references));
}

async function loadInsightHistory(append = false) {
  const request = ++insightDialogRequest;
  const output = byId("insight-history-list");
  const message = byId("insight-dialog-message");
  const more = byId("insight-history-more");
  if (!append) {
    output.replaceChildren();
    more.hidden = true;
  }
  more.disabled = true;
  message.textContent = "正在读取历史洞察…";
  try {
    const result = await api(append ? "insight-history?before=" + historyNext : "insight-history");
    if (!insightDialog.open || request !== insightDialogRequest) return;
    for (const item of result.items) {
      const row = create("li");
      const button = create("button", "", "insight-history-entry");
      button.append(
        create("strong", item.note_title),
        create("span", item.conclusion, "history-summary"),
        create("small", item.perspective_name + " · " + formatInsightDate(item.created_at)),
      );
      button.addEventListener("click", () => openSavedInsight(item.id, button));
      row.append(button);
      output.append(row);
    }
    message.textContent = output.childElementCount ? "" : "暂无历史洞察。成功生成的报告会自动保存到这里。";
    historyNext = result.next;
    more.hidden = historyNext == null;
  } catch (error) {
    if (insightDialog.open && request === insightDialogRequest) message.textContent = error.message;
  } finally {
    more.disabled = false;
  }
}

function openInsightHistory(restore = false) {
  byId("insight-guide-text").hidden = byId("insight-report").hidden = byId("insight-history-back").hidden = true;
  byId("insight-dialog-tools").hidden = true;
  byId("insight-history").hidden = false;
  byId("insight-dialog-title").textContent = "历史洞察";
  if (!insightDialog.open) insightDialog.showModal();
  if (restore) {
    byId("insight-dialog-message").textContent = "";
    insightDialogBody.scrollTop = historyScroll;
    historyTrigger?.focus({ preventScroll: true });
  } else {
    insightDialogBody.scrollTop = 0;
    loadInsightHistory();
  }
}

async function openSavedInsight(id, button) {
  const request = ++insightDialogRequest;
  const message = byId("insight-dialog-message");
  const listScroll = insightDialogBody.scrollTop;
  message.textContent = "正在打开报告…";
  try {
    const saved = await api("insight-history/" + id);
    if (!insightDialog.open || request !== insightDialogRequest) return;
    historyScroll = listScroll;
    historyTrigger = button;
    openInsightReport(saved, true);
  } catch (error) {
    if (insightDialog.open && request === insightDialogRequest) message.textContent = error.message;
  }
}

function renderInsight() {
  renderBrowsePreviewControls();
  const content = byId("insight-body");
  const result = insights.get(insightKey());
  const button = byId("generate");
  const report = byId("insight-inline-report");
  const tools = byId("insight-inline-tools");
  report.hidden = !result?.conclusion;
  tools.hidden = report.hidden;
  byId("insight-panel").classList.toggle("has-report", !report.hidden);
  placeInsightReport();
  button.disabled = Boolean(generationKey) || !batch[index] || !activePerspective;
  button.textContent = result ? "重新生成" : "生成洞察";
  button.classList.toggle("primary", !result?.conclusion);
  button.classList.toggle("text-button", Boolean(result?.conclusion));
  content.replaceChildren();
  if (result?.conclusion) {
    fillInsightReport(report, tools, result);
    if (result.historyId || result.historySaveFailed) {
      content.append(create("p", result.historySaveFailed
        ? "已生成，但暂时无法保存到本机历史。" : "已保存到历史洞察。", "muted insight-save-status"));
    }
  } else {
    report.replaceChildren();
    const text = result?.message || (generationKey === insightKey()
      ? "正在比较相关笔记，生成可能需要一两分钟…"
      : activePerspective?.focus || (activePerspective ? "按你写下的分析重点阅读这组笔记。" : "请选择洞察视角。"));
    content.append(create("p", text, "muted"));
  }
}

function placeInsightReport() {
  const report = byId("insight-inline-report");
  const status = byId("insight-body");
  const actions = byId("generate").parentElement;
  if (desktopReview.matches && !report.hidden) {
    const afterReport = insights.get(insightKey())?.historySaveFailed ? actions : status;
    if (report.nextElementSibling !== afterReport) afterReport.before(report);
  } else if (actions.nextElementSibling !== report) {
    actions.after(report);
  }
}

function renderOrganizer(note, message = "") {
  byId("organize-trash").disabled = !note;
  if (inlineReviewEditor.matches) {
    organize.hidden = !note;
    byId("note").hidden = Boolean(note);
  }
  if (organize.hidden) return;
  const card = batch[index];
  const body = byId("organize-note");
  byId("organize-status").textContent = message || (card && !note ? "正在读取笔记详情…" : "");
  byId("organize-edit").disabled = !note?.revision || note.type !== "plain_text";
  byId("organize-tags").disabled = !note?.tag_revision;
  byId("organize-skip").disabled = !card;
  byId("organize-context").hidden = !note;
  if (!note) {
    body.replaceChildren();
    if (!card) body.append(create("p", "本批没有待整理的笔记。"));
    return;
  }
  if (note.type !== "plain_text") {
    byId("organize-status").textContent = message || "可以查看和整理标签。正文编辑适用于纯文本笔记。";
  }
  byId("organize-date").textContent = note.created.slice(0, 10);
  byId("organize-title").textContent = note.title;
  renderOrganizerTags(note);
  body.replaceChildren(noteBody(note));
  body.scrollTop = 0;
}

function setOrganizer(open) {
  organize.hidden = !open;
  byId("insight-panel").hidden = open;
  if (open && !editingNote && !editingTags && !changingNote) renderOrganizer(currentDetail, currentDetailError);
  if (!open && editingTags) setTagEditor(false);
}

function renderInsightDisclosure() {
  const toggle = byId("review-insight-toggle");
  const inline = inlineReviewEditor.matches;
  toggle.hidden = !inline;
  toggle.textContent = reviewInsightOpen ? "收起洞察" : "洞察";
  toggle.setAttribute("aria-expanded", String(reviewInsightOpen));
  byId("review-workspace").hidden = inline && !reviewInsightOpen;
  byId("layout").classList.toggle("insight-open", inline && reviewInsightOpen);
}

function placeReviewEditor() {
  const active = document.activeElement;
  const preview = byId("note");
  const insight = byId("insight-panel");
  const chat = byId("xiaobu-open");
  const trash = byId("organize-trash");
  const apply = byId("apply");
  const tools = byId("review-note-tools");
  const controls = byId("note-controls");
  const restoreFocus = active === chat || active === apply || organize.contains(active);
  if (inlineReviewEditor.matches) {
    preview.after(organize);
    byId("review-workspace").before(controls);
    byId("review-end-tools").append(trash);
    tools.append(chat);
    tools.after(apply);
    insight.hidden = false;
    if (editingNote || editingTags || changingNote) {
      organize.hidden = !currentDetail;
      preview.hidden = Boolean(currentDetail);
    } else renderOrganizer(currentDetail, currentDetailError);
  } else {
    preview.after(controls);
    insight.after(organize);
    byId("organize-actions").append(trash);
    byId("mobile-review-tabs").append(chat);
    byId("filters").append(apply);
    preview.hidden = false;
    if (currentDetail) displayNote(preview, currentDetail);
    const pane = editingNote || editingTags || changingNote
      ? "organize" : byId("layout").dataset.mobilePane || "note";
    setMobileReviewPane(pane);
    setOrganizer(pane === "organize");
  }
  renderInsightDisclosure();
  showMessage(byId("message").textContent);
  if (restoreFocus) active.focus({ preventScroll: true });
}

function setMobileReviewPane(pane) {
  byId("layout").dataset.mobilePane = pane;
  for (const button of byId("mobile-review-tabs").querySelectorAll("[data-review-pane]")) {
    button.setAttribute("aria-pressed", String(button.dataset.reviewPane === pane));
  }
}

function setMobileDirectory(open) {
  byId("browse").classList.toggle("mobile-directory-open", open);
  byId("mobile-directory-open").setAttribute("aria-expanded", String(open));
  if (open) byId("mobile-directory-close").focus();
}

function changeEditMode(active) {
  editingNote = active;
  organize.classList.toggle("body-editing", active);
  byId("organize-form").hidden = !active;
  byId("organize-note").hidden = byId("organize-actions").hidden = active;
}

function updateBodyCount() {
  const count = byId("organize-body").value.match(/\S/gu)?.length ?? 0;
  byId("organize-body-count").textContent = "正文 " + count.toLocaleString("zh-CN") + " 字";
}

function tagDraftHasChanges() {
  return Boolean(tagDraft?.add.size || tagDraft?.remove.size);
}

function hasPendingNoteWork() {
  return editingNote || changingNote || (editingTags && tagDraftHasChanges());
}

function canLeaveNote() {
  if (!hasPendingNoteWork()) return true;
  byId("organize-status").textContent = changingNote ? "正在处理这条笔记…" : "请先保存或取消编辑。";
  return false;
}

function setTagEditor(active) {
  editingTags = active;
  organize.classList.toggle("tag-editing", active);
  byId("tag-edit-form").hidden = !active;
  byId("organize-note").hidden = active;
  const button = byId("organize-tags");
  button.setAttribute("aria-expanded", String(active));
  button.hidden = active;
}

function renderOrganizerTags(note, focusId) {
  const list = byId("tag-edit-list");
  list.replaceChildren();
  if (!editingTags) {
    for (const name of note.tags) list.append(create("span", name, "chip"));
    if (!note.tags.length) list.append(create("span", "暂无标签", "muted"));
    return;
  }
  for (const tag of note.tag_details) {
    const removed = tagDraft.remove.has(tag.id);
    const chip = create("span", "", removed ? "editable-tag removed-tag" : "editable-tag");
    chip.append(create("span", tag.name));
    if (tag.type === "system") chip.append(create("small", "系统"));
    else if (tag.id) {
      const toggle = create("button", removed ? "撤回" : "×");
      toggle.type = "button";
      toggle.dataset.tagId = tag.id;
      toggle.setAttribute("aria-label", (removed ? "撤回移除 " : "移除 ") + tag.name);
      toggle.addEventListener("click", () => {
        if (removed) tagDraft.remove.delete(tag.id);
        else tagDraft.remove.add(tag.id);
        updateOrganizerTreeSelection(tag.name, removed);
        renderOrganizerTags(note, tag.id);
      });
      chip.append(toggle);
    }
    list.append(chip);
  }
  for (const name of tagDraft.add) {
    const chip = create("span", "", "editable-tag new-tag");
    chip.append(create("span", name), create("small", "新增"));
    const cancel = create("button", "×");
    cancel.type = "button";
    cancel.setAttribute("aria-label", "撤回新增 " + name);
    cancel.addEventListener("click", () => {
      tagDraft.add.delete(name);
      updateOrganizerTreeSelection(name, false);
      renderOrganizerTags(note);
      byId("tag-edit-input").focus();
    });
    chip.append(cancel);
    list.append(chip);
  }
  if (!list.childElementCount) list.append(create("span", "暂无标签", "muted"));
  updateTagSaveButton();
  if (focusId) [...list.querySelectorAll("button")].find(button => button.dataset.tagId === focusId)?.focus();
}

function updateTagSaveButton() {
  byId("tag-edit-save").disabled = changingNote || !tagDraftHasChanges();
}

async function saveTagDraft(payload) {
  changingNote = true;
  let saved = false;
  const form = byId("tag-edit-form");
  const list = byId("tag-edit-list");
  form.inert = list.inert = true;
  byId("organize-status").textContent = "正在保存标签…";
  try {
    const { note, warning } = await api("note/tags", payload);
    currentDetail = note;
    batch[index] = { ...batch[index], tags: note.tags };
    if (!inlineReviewEditor.matches) displayNote(byId("note"), note);
    if (warning) {
      tagDraft.add = new Set(payload.add.filter(name => !note.tags.includes(name)));
      tagDraft.remove = new Set(payload.remove.filter(id => note.tag_details.some(tag => tag.id === id)));
      byId("organize-status").textContent = warning;
      renderOrganizerTags(note);
      renderOrganizerTagTree();
    } else {
      setTagEditor(false);
      renderOrganizer(note, "标签已保存到得到大脑。");
      saved = true;
    }
    readStatus(true);
  } catch (error) {
    byId("organize-status").textContent = error.message;
  } finally {
    changingNote = false;
    form.inert = list.inert = false;
    if (editingTags) {
      updateTagSaveButton();
      byId(tagDraftHasChanges() ? "tag-edit-save" : "tag-edit-cancel").focus();
    }
    if (saved) byId("organize-tags").focus();
  }
}

function removeCurrentCard(message) {
  if (index === batch.length - 1) reviewComplete = true;
  batch.splice(index, 1);
  index = Math.max(0, Math.min(index, batch.length - 1));
  renderCard();
  showMessage(message);
}

function skipCurrentCard() {
  if (!batch[index] || !canLeaveNote()) return;
  clearTimeout(undoTimer);
  skippedCard = { card: batch[index], index, complete: reviewComplete };
  removeCurrentCard();
  undoTimer = setTimeout(clearSkipUndo, 12000);
}

function renderReviewControls() {
  byId("apply").hidden = reviewComplete || !batch[index];
  if (!batch[index]) return;
  byId("previous").disabled = index === 0;
  const last = index === batch.length - 1;
  byId("next").textContent = last ? (reviewComplete ? "换一批" : "完成本批") : "下一张 ›";
  byId("position").textContent = (index + 1) + " / " + batch.length + (reviewComplete ? " · 已完成" : "");
}

async function renderCard() {
  const token = ++noteRequest;
  const card = batch[index];
  const panel = byId("note");
  hasReviewBatch = true;
  byId("insight-panel").scrollTop = 0;
  rememberReview();
  if (editingTags) setTagEditor(false);
  currentDetail = null;
  currentDetailError = "";
  panel.scrollTop = 0;
  byId("note-controls").hidden = !card;
  const original = byId("review-original");
  original.hidden = !card?.url;
  if (card?.url) original.href = card.url;
  renderXiaobuButton();
  renderInsight();
  renderOrganizer();
  renderReviewControls();
  if (!card) {
    const empty = create("div", "", "review-empty");
    empty.append(
      create("h2", reviewComplete ? "本批回顾已完成" : "当前范围没有匹配的笔记"),
      create("p", reviewComplete ? "想接着看，可以再抽一批。" : "调整标签范围后，再开始回顾。", "muted"),
    );
    const action = create("button", reviewComplete ? "换一批" : "调整范围", "primary");
    action.addEventListener("click", () => reviewComplete ? loadView() : openPicker("review"));
    empty.append(action);
    panel.replaceChildren(empty);
    return;
  }
  panel.replaceChildren(noteMeta(card), create("h2", card.title), create("p", card.preview, "muted"));
  try {
    const note = await api("note/" + encodeURIComponent(card.id));
    if (token !== noteRequest) return;
    currentDetail = note;
    if (!inlineReviewEditor.matches) displayNote(panel, note);
    renderOrganizer(note);
    recentlySeen[card.id] = Date.now();
    recentlySeen = Object.fromEntries(Object.entries(recentlySeen).sort((a, b) => b[1] - a[1]).slice(0, 1500));
    store.write("review-seen", recentlySeen);
  } catch (error) {
    if (token === noteRequest) {
      currentDetailError = error.message;
      panel.append(create("p", error.message));
      renderOrganizer(null, error.message);
    }
  }
}

function selectDirectory(key, names, filters = {}) {
  if ((names.length === 1 && key !== "untagged") || names.length === 2) expandedGroups.add(key);
  browseScope = { key, names, filters };
  renderDirectory();
  if (byId("browse").classList.contains("mobile-directory-open")) {
    setMobileDirectory(false);
    byId("mobile-directory-open").focus();
  }
  loadView();
}

function renderTagTree(tree, search, options) {
  const { expanded, visibleLeaves, row, roots = [], limitSearchLeaves = false } = options;
  const scroll = tree.scrollTop;
  const query = search.trim().toLocaleLowerCase();
  const contains = value => value.toLocaleLowerCase().includes(query);
  const block = (node, item, children) => {
    const open = Boolean(query) || expanded.has(node.key);
    const group = create("div");
    const heading = create("div", "", "tree-heading");
    heading.dataset.key = node.key;
    const toggle = create("button", open ? "▾" : "▸", "tree-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", "展开或收起 " + node.name);
    toggle.disabled = Boolean(query);
    toggle.addEventListener("click", () => {
      if (open) expanded.delete(node.key);
      else expanded.add(node.key);
      renderTagTree(tree, search, options);
      const heading = [...tree.querySelectorAll(".tree-heading")].find(element => element.dataset.key === node.key);
      heading?.firstElementChild.focus({ preventScroll: true });
    });
    heading.append(toggle, item);
    group.append(heading);
    if (open) group.append(children());
    return group;
  };

  tree.replaceChildren(...roots);
  let visible = 0;
  for (const root of directory) {
    const branches = root.children.map(branch => ({
      branch,
      leaves: contains(root.name) || contains(branch.name)
        ? branch.tags : branch.tags.filter(item => contains(item.tag)),
    })).filter(({ leaves }) => leaves.length);
    if (!branches.length) continue;
    visible++;
    tree.append(block(root, row(root.name, root.count, [root.name]), () => {
      const branchRows = create("div", "", "tree-children");
      for (const { branch, leaves } of branches) {
        const names = [root.name, branch.name];
        branchRows.append(block(branch, row(branch.name, branch.count, names), () => {
          const leafRows = create("div", "", "tree-children");
          const truncated = (!query || limitSearchLeaves) && !visibleLeaves.has(branch.key) && leaves.length > 12;
          for (const { tag, count } of truncated ? leaves.slice(0, 12) : leaves) {
            leafRows.append(row(tag, count, [...names, tag]));
          }
          if (truncated) {
            const more = create("button", "显示其余 " + (leaves.length - 12) + " 个标签", "tree-more");
            more.type = "button";
            more.addEventListener("click", () => {
              const hiddenTag = leaves[12].tag;
              const previousTop = more.getBoundingClientRect().top;
              visibleLeaves.add(branch.key);
              renderTagTree(tree, search, options);
              const next = [...tree.querySelectorAll(".level-3")].find(element => element.dataset.tag === hiddenTag);
              const focus = next?.matches("button") ? next : next?.querySelector("input");
              if (next) tree.scrollTop += next.getBoundingClientRect().top - previousTop;
              focus?.focus({ preventScroll: true });
            });
            leafRows.append(more);
          }
          return leafRows;
        }));
      }
      return branchRows;
    }));
  }
  if (query && !visible) tree.append(create("p", "没有匹配的标签。", "muted"));
  tree.scrollTop = scroll;
}

function tagRow(label, count, level, selectable) {
  const tag = selectable === null ? "span" : selectable ? "label" : "button";
  const element = create(tag, "", "directory-row level-" + level);
  element.append(create("span", label));
  if (count !== undefined) {
    element.append(create("span", count === null ? "…" : count.toLocaleString(), "tree-count"));
  }
  if (level === 3) element.dataset.tag = label;
  return element;
}

function updateOrganizerTreeSelection(name, checked) {
  const row = byId("tag-edit-tree").querySelector('[data-tag="' + CSS.escape(name) + '"]');
  const checkbox = row?.querySelector("input");
  if (checkbox) checkbox.checked = checked;
}

function renderOrganizerTagTree() {
  const query = byId("tag-edit-input").value.trim();
  const currentTags = new Map(currentDetail.tag_details.map(tag => [tag.name, tag]));
  const createTag = byId("tag-edit-add");
  createTag.hidden = !query || !currentStatus || currentTags.has(query)
    || tagDraft.add.has(query) || currentStatus.tags.some(([name]) => name === query);
  const tree = byId("tag-edit-tree");
  renderTagTree(tree, query, {
    expanded: organizeExpanded, visibleLeaves: organizeVisibleLeaves, limitSearchLeaves: true,
    row: (name, count, names) => {
      const leaf = names.length === 3;
      const row = tagRow(name, count, names.length, leaf ? true : null);
      if (!leaf) {
        row.addEventListener("click", () => row.previousElementSibling.click());
        return row;
      }
      const tag = currentTags.get(name);
      const checkbox = create("input");
      checkbox.type = "checkbox";
      checkbox.checked = tag ? !tagDraft.remove.has(tag.id) : tagDraft.add.has(name);
      checkbox.disabled = Boolean(tag && (tag.type === "system" || !tag.id));
      checkbox.setAttribute("aria-label", names.join(" / "));
      checkbox.addEventListener("change", () => {
        if (tag) {
          if (checkbox.checked) tagDraft.remove.delete(tag.id);
          else tagDraft.remove.add(tag.id);
        } else if (checkbox.checked) tagDraft.add.add(name);
        else tagDraft.add.delete(name);
        renderOrganizerTags(currentDetail);
      });
      row.prepend(checkbox);
      return row;
    },
  });
  if (!tree.childElementCount) tree.append(create("p", "暂无可选标签。", "muted"));
}

function renderDirectory() {
  const scopeRow = (label, count, names, key = JSON.stringify(names), filters = {}) => {
    const button = tagRow(label, count, names.length, false);
    button.setAttribute("aria-pressed", String(browseScope.key === key));
    button.addEventListener("click", () => selectDirectory(key, names, filters));
    return button;
  };
  renderTagTree(byId("tag-tree"), byId("tree-query").value, {
    expanded: expandedGroups, visibleLeaves: browseVisibleLeaves,
    row: (label, count, names) => scopeRow(label, count, names, JSON.stringify(names),
      names.length === 3 ? { include: [label] } : {}),
    roots: [
      scopeRow("全部笔记", undefined, [], "all"),
      scopeRow("无标签笔记", currentStatus?.untagged ?? null, ["无标签笔记"], "untagged", { untagged: true }),
    ],
  });
  byId("directory-stats").textContent = currentStatus
    ? currentStatus.tags.length.toLocaleString() + " 个原始标签" : "正在读取标签…";
}

function renderReviewTree() {
  const lists = draft[pickerMode];
  const paths = draft[pickerMode + "Paths"];
  const otherMode = pickerMode === "include" ? "exclude" : "include";
  renderTagTree(byId("picker-list"), byId("picker-query").value, {
    expanded: reviewExpanded, visibleLeaves: reviewVisibleLeaves,
    row: (label, count, names) => {
      const isLeaf = names.length === 3;
      const selected = isLeaf ? lists : paths;
      const value = isLeaf ? label : JSON.stringify(names);
      const element = tagRow(label, count, names.length, true);
      const checkbox = create("input");
      checkbox.type = "checkbox";
      checkbox.checked = selected.has(value);
      checkbox.disabled = draft.untagged;
      checkbox.setAttribute("aria-label", names.join(" / "));
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          selected.add(value);
          draft[isLeaf ? otherMode : otherMode + "Paths"].delete(value);
        } else selected.delete(value);
        renderPickerSelection();
      });
      element.prepend(checkbox);
      return element;
    },
  });
}

async function refreshDirectory() {
  const token = ++directoryToken;
  directory = buildDirectory(currentStatus?.tags || [], overrides);
  const groups = directoryGroups(directory);
  renderDirectory();
  if (editingTags && !changingNote) renderOrganizerTagTree();
  if (picker.open) renderPicker();
  if (!groups.length) return;
  try {
    const { counts } = await api("group-counts", { groups: groups.map(group => group.tags) });
    if (token !== directoryToken) return;
    groups.forEach(({ node }, index) => { node.count = counts[index]; });
    renderDirectory();
    if (editingTags) {
      const countsByKey = new Map(groups.map(({ node }) => [node.key, node.count]));
      for (const heading of byId("tag-edit-tree").querySelectorAll(".tree-heading")) {
        heading.querySelector(".tree-count").textContent = countsByKey.get(heading.dataset.key)?.toLocaleString() ?? "…";
      }
    }
    if (picker.open && pickerPurpose === "review") renderReviewTree();
  } catch (error) {
    if (token === directoryToken && mode === "browse") showMessage(error.message);
  }
}

function renderPicker(updateSelection = true) {
  const list = byId("picker-list");
  byId("picker-include").setAttribute("aria-pressed", String(pickerMode === "include"));
  byId("picker-exclude").setAttribute("aria-pressed", String(pickerMode === "exclude"));
  if (pickerPurpose === "review") {
    list.classList.add("picker-tree");
    byId("picker-more").hidden = true;
    renderReviewTree();
    if (updateSelection) renderPickerSelection();
    return;
  }
  list.classList.remove("picker-tree");
  const selected = draft.tags;
  const query = byId("picker-query").value.trim().toLocaleLowerCase();
  const options = (currentStatus?.tags || []).filter(([tag]) => tag.toLocaleLowerCase().includes(query));
  list.replaceChildren();
  for (const [tag, count] of options.slice(0, pickerLimit)) {
    const label = create("label", "", "picker-option");
    const checkbox = create("input");
    checkbox.type = "checkbox";
    checkbox.checked = selected.has(tag);
    const text = create("span", tag);
    text.append(create("small", pathForTag(tag, overrides).join(" / ")));
    label.append(checkbox, text, create("span", count.toLocaleString(), "tree-count"));
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) {
        selected.add(tag);
      } else selected.delete(tag);
      renderPickerSelection();
    });
    list.append(label);
  }
  if (!options.length) list.append(create("p", "没有匹配的原始标签。", "muted"));
  byId("picker-more").hidden = pickerLimit >= options.length;
  byId("picker-include").setAttribute("aria-pressed", String(pickerMode === "include"));
  byId("picker-exclude").setAttribute("aria-pressed", String(pickerMode === "exclude"));
  if (updateSelection) renderPickerSelection();
}

function renderPickerSelection() {
  const output = byId("picker-selection");
  output.replaceChildren();
  const entries = pickerPurpose === "manage"
    ? [["已选", draft.tags]]
    : [["包含任一", draft.include, draft.includePaths], ["排除", draft.exclude, draft.excludePaths]];
  for (const [label, tags, paths = new Set()] of entries) {
    if ((!tags.size && !paths.size) || draft.untagged) continue;
    const line = create("div", "", "picker-selection-line");
    line.append(create("span", label, "muted"));
    for (const [values, isPath] of [[tags, false], [paths, true]]) {
      for (const value of values) {
        const tag = isPath ? JSON.parse(value).join(" / ") : value;
        const button = create("button", tag + " ×", "chip");
        button.setAttribute("aria-label", "取消选择 " + tag);
        button.addEventListener("click", () => {
          values.delete(value);
          renderPicker();
        });
        line.append(button);
      }
    }
    output.append(line);
  }
  if (pickerPurpose === "manage") byId("picker-apply").disabled = !draft.tags.size;
  else updatePickerCount();
}

function updatePickerCount() {
  clearTimeout(pickerCountTimer);
  const token = ++pickerCountToken;
  const count = byId("picker-match");
  const apply = byId("picker-apply");
  count.textContent = "正在计算匹配数…";
  apply.disabled = true;
  byId("picker-clear").hidden = !draft.untagged && !draft.include.size && !draft.exclude.size
    && !draft.includePaths.size && !draft.excludePaths.size && draft.timeRange === "all";
  if (draft.timeRange === "custom") {
    if (!draft.startDate || !draft.endDate) {
      count.textContent = "请选择开始和结束日期";
      return;
    }
    if (draft.startDate > draft.endDate) {
      count.textContent = "结束日期不能早于开始日期";
      return;
    }
  }
  const filters = reviewFilters(draft);
  pickerCountTimer = setTimeout(async () => {
    if (!picker.open || pickerPurpose !== "review" || token !== pickerCountToken) return;
    try {
      const { total } = await api("review/count", { filters });
      if (!picker.open || pickerPurpose !== "review" || token !== pickerCountToken) return;
      count.textContent = total ? "匹配 " + total.toLocaleString("zh-CN") + " 条"
        : "匹配 0 条 · 请调整条件";
      apply.disabled = total === 0;
    } catch {
      if (picker.open && pickerPurpose === "review" && token === pickerCountToken) {
        count.textContent = "匹配数暂不可用";
        apply.disabled = false;
      }
    }
  }, 140);
}

function renderPickerDates() {
  byId("picker-time-range").value = draft.timeRange;
  byId("picker-dates").hidden = draft.timeRange !== "custom";
  byId("picker-start-date").value = draft.startDate;
  byId("picker-end-date").value = draft.endDate;
}

function targetOptions() {
  const rootName = byId("target-level1").value.trim();
  const root = directory.find(node => node.name === rootName);
  for (const [id, nodes] of [["level1-options", directory], ["level2-options", root?.children || []]]) {
    byId(id).replaceChildren(...nodes.map(node => {
      const option = create("option");
      option.value = node.name;
      return option;
    }));
  }
}

function openPicker(purpose) {
  pickerPurpose = purpose;
  pickerMode = "include";
  pickerLimit = 90;
  const manage = purpose === "manage";
  draft = manage ? { tags: new Set() } : {
    include: new Set(settings.include), exclude: new Set(settings.exclude),
    includePaths: new Set(settings.includePaths), excludePaths: new Set(settings.excludePaths),
    untagged: Boolean(settings.untagged),
    timeRange: settings.timeRange || "all", startDate: settings.startDate || "", endDate: settings.endDate || "",
  };
  byId("picker-title").textContent = manage ? "整理标签分类" : "回顾筛选";
  byId("picker-help").hidden = !manage;
  const query = byId("picker-query");
  const queryLabel = manage ? "查找原始标签" : "查找标签或分类";
  query.setAttribute("aria-label", queryLabel);
  query.placeholder = queryLabel;
  query.value = "";
  byId("picker-modes").hidden = manage;
  if (manage) byId("picker-dates").hidden = true;
  else renderPickerDates();
  byId("picker-match").hidden = manage;
  byId("picker-clear").hidden = true;
  byId("taxonomy-target").hidden = !manage;
  byId("picker-untagged").checked = Boolean(draft.untagged);
  byId("picker-apply").textContent = manage ? "移动到此分类" : "应用并开始回顾";
  byId("picker-apply").disabled = false;
  byId("taxonomy-target").reset();
  targetOptions();
  renderPicker();
  picker.showModal();
  if (inlineReviewEditor.matches) query.focus();
}

async function loadView(append = false) {
  if (!canLeaveNote()) return;
  const listingPage = append ? browseListing : null;
  if (append && !listingPage) return;
  const token = ++viewRequest;
  const scope = mode === "review" ? (reviewCategory ? { ...categoryFilters(reviewCategory), ...reviewDateFilters(settings) } : reviewFilters())
    : listingPage?.filters || { ...categoryFilters(browseScope), query: byId("query").value };
  showMessage();
  try {
    if (mode === "review") {
      if (!countLoaded) return;
      const count = parseInt(byId("count").value, 10);
      settings = { ...settings, count };
      store.write("review-settings", settings);
      const result = await api("review", { filters: scope, count, recent: recentlySeen });
      if (token !== viewRequest || hasPendingNoteWork()) return;
      savedReview = null;
      clearSkipUndo();
      appliedFilters = scope;
      batch = result.items;
      index = 0;
      reviewComplete = false;
      setMobileReviewPane("note");
      renderCard();
    } else {
      const offset = listingPage?.offset || 0;
      const order = listingPage?.order || browseSort.value;
      const result = await api("browse", { filters: scope, offset, order });
      if (token !== viewRequest) return;
      const currentListing = listingPage || { filters: scope, order, items: [] };
      currentListing.total = result.total;
      currentListing.offset = offset + result.items.length;
      browseListing = currentListing;
      const hasCategory = Boolean(browseScope.names.length);
      const hasSearch = Boolean(scope.query.trim());
      const matchCount = byId("browse-count");
      byId("browse-scope").textContent = browseScope.names.join(" / ");
      byId("browse-scope").hidden = byId("browse-review").hidden = !hasCategory;
      byId("browse-context").hidden = !hasCategory && !hasSearch;
      matchCount.hidden = !hasSearch;
      matchCount.textContent = hasSearch ? "匹配 " + result.total.toLocaleString() + " 条" : "";
      const listing = byId("browse-list");
      if (!append) {
        listing.replaceChildren();
        byId("browse-results").scrollTop = 0;
      }
      if (!result.total && !append) listing.append(create("p", "没有匹配的笔记。", "muted"));
      const initialLength = currentListing.items.length;
      const ids = new Set(currentListing.items.map(note => note.id));
      for (const note of result.items) {
        if (ids.has(note.id)) continue;
        ids.add(note.id);
        const position = currentListing.items.push(note) - 1;
        const card = create("article", "", "browse-card");
        const title = create("button", note.title, "browse-note");
        card.addEventListener("click", event => {
          const selection = document.getSelection();
          if (event.target !== title && selection && !selection.isCollapsed && card.contains(selection.anchorNode)) return;
          title.focus({ preventScroll: true });
          browsePreview = { listing: currentListing, index: position };
          showPreview(note.id);
        });
        const meta = noteMeta(note);
        if (note.tags.length > 2) {
          const moreTags = create("span", "+" + (note.tags.length - 2), "browse-tag-count muted");
          moreTags.setAttribute("aria-label", "另有 " + (note.tags.length - 2) + " 个标签");
          meta.append(moreTags);
        }
        card.append(meta, title, create("p", note.preview, "browse-raw-preview"),
          create("p", browseSummary(note), "browse-summary"));
        listing.append(card);
      }
      byId("more").hidden = currentListing.offset >= currentListing.total || !result.items.length;
      if (append && currentListing.items.length > initialLength) return listing.children[initialLength]?.querySelector(".browse-note");
    }
  } catch (error) {
    if (token === viewRequest) showMessage(error.message);
  }
}

function switchMode(value, load = true) {
  if (value !== mode && !canLeaveNote()) return;
  mode = value;
  renderXiaobuButton();
  showMessage();
  const review = mode === "review";
  document.body.classList.toggle("review-mode", review);
  document.body.classList.toggle("browse-mode", !review);
  byId("heading").textContent = review ? "回顾" : "全部笔记";
  for (const [tab, active] of [["review-tab", review], ["browse-tab", !review]]) {
    if (active) byId(tab).setAttribute("aria-current", "page");
    else byId(tab).removeAttribute("aria-current");
  }
  byId("browse").hidden = review;
  setMobileDirectory(false);
  byId("layout").hidden = byId("filters").hidden = !review;
  if (!load) ++viewRequest;
  else if (review && savedReview && currentStatus?.phase === "ready") {
    restoreReview().catch(error => showMessage(error.message));
  } else if (!review || (!hasReviewBatch && !savedReview)) loadView();
  else ++viewRequest;
}

async function readStatus(refreshTags = false) {
  clearTimeout(statusTimer);
  const status = byId("status");
  const sync = byId("sync");
  try {
    const previousCount = currentStatus?.count;
    const previousPhase = currentStatus?.phase;
    currentStatus = await api("status");
    const { phase, count, error } = currentStatus;
    const total = count.toLocaleString("zh-CN");
    const label = phase === "error" ? "同步失败 · " + total + " 条"
      : phase === "loading" ? "同步中 · " + total + " 条" : "已同步 · " + total + " 条";
    if (status.textContent !== label) status.textContent = label;
    status.title = error || "";
    status.dataset.phase = phase;
    sync.textContent = phase === "error" ? "重试" : "同步";
    sync.disabled = phase === "loading";
    if (refreshTags || count !== previousCount || phase !== previousPhase) refreshDirectory();
    const initial = !countLoaded && count > 0;
    countLoaded = count;
    if (mode === "review" && savedReview) {
      if (phase === "ready") await restoreReview().catch(error => showMessage(error.message));
    } else if (initial || (phase === "ready" && previousPhase === "loading" && (mode === "browse" || !hasReviewBatch))) {
      await loadView();
    }
    if (phase === "ready" && !count) {
      byId("note").replaceChildren(create("p", "得到大脑还没有可读取的笔记。", "muted"));
    }
    if (phase === "error" && !count) {
      byId("note").replaceChildren(create("p", error, "muted"));
    }
    if (phase === "loading") statusTimer = setTimeout(readStatus, 2000);
  } catch {
    status.textContent = "本地服务暂未连接";
    status.dataset.phase = "error";
    statusTimer = setTimeout(readStatus, 5000);
  }
}

byId("count").value = settings.count + " 张";
byId("count").addEventListener("change", event => {
  if (canLeaveNote()) loadView();
  else event.target.value = settings.count + " 张";
});
byId("filters").addEventListener("submit", event => { event.preventDefault(); loadView(); });
byId("search-form").addEventListener("submit", event => { event.preventDefault(); loadView(); });
browseSort.value = store.read("browse-order", "newest") === "oldest" ? "oldest" : "newest";
browseSort.addEventListener("change", () => {
  store.write("browse-order", browseSort.value);
  loadView();
});
byId("tree-query").addEventListener("input", renderDirectory);
byId("review-insight-toggle").addEventListener("click", () => {
  reviewInsightOpen = !reviewInsightOpen;
  renderInsightDisclosure();
});
byId("choose-review-tags").addEventListener("click", () => { if (canLeaveNote()) openPicker("review"); });
byId("manage-tags").addEventListener("click", () => openPicker("manage"));
byId("mobile-directory-open").addEventListener("click", () => setMobileDirectory(true));
byId("mobile-directory-close").addEventListener("click", () => {
  setMobileDirectory(false);
  byId("mobile-directory-open").focus();
});
byId("mobile-review-tabs").addEventListener("click", event => {
  const pane = event.target.closest("button")?.dataset.reviewPane;
  if (!pane || (pane !== "organize" && !canLeaveNote())) return;
  if (pane !== "note" && organize.hidden === (pane === "organize")) setOrganizer(pane === "organize");
  setMobileReviewPane(pane);
});
byId("picker-cancel").addEventListener("click", () => picker.close());
byId("picker-query").addEventListener("input", () => { pickerLimit = 90; renderPicker(false); });
byId("picker-more").addEventListener("click", () => { pickerLimit += 90; renderPicker(false); });
byId("picker-include").addEventListener("click", () => { pickerMode = "include"; renderPicker(false); });
byId("picker-exclude").addEventListener("click", () => { pickerMode = "exclude"; renderPicker(false); });
for (const [id, field] of [["picker-time-range", "timeRange"], ["picker-start-date", "startDate"], ["picker-end-date", "endDate"]]) {
  byId(id).addEventListener("change", event => {
    draft[field] = event.target.value;
    byId("picker-dates").hidden = draft.timeRange !== "custom";
    updatePickerCount();
  });
}
byId("picker-clear").addEventListener("click", () => {
  if (pickerPurpose !== "review") return;
  draft = {
    include: new Set(), exclude: new Set(), includePaths: new Set(), excludePaths: new Set(),
    untagged: false, timeRange: "all", startDate: "", endDate: "",
  };
  byId("picker-untagged").checked = false;
  renderPickerDates();
  renderPicker();
});
byId("picker-untagged").addEventListener("change", event => { draft.untagged = event.target.checked; renderPicker(); });
byId("target-level1").addEventListener("input", targetOptions);
byId("taxonomy-target").addEventListener("submit", event => {
  event.preventDefault();
  byId("picker-apply").click();
});
byId("picker-apply").addEventListener("click", async () => {
  if (pickerPurpose === "review") {
    if (!canLeaveNote()) return;
    settings = {
      ...settings, include: [...draft.include], exclude: [...draft.exclude],
      includePaths: [...draft.includePaths], excludePaths: [...draft.excludePaths], untagged: draft.untagged,
      timeRange: draft.timeRange, startDate: draft.startDate, endDate: draft.endDate,
    };
    reviewCategory = null;
    store.write("review-settings", settings);
    renderReviewScope();
    picker.close();
    loadView();
    return;
  }
  const path = [byId("target-level1").value.trim(), byId("target-level2").value.trim()];
  if (!byId("taxonomy-target").reportValidity() || path.some(name => !name) || !draft.tags.size) return;
  overrides = { ...overrides, ...Object.fromEntries([...draft.tags].map(tag => [tag, path])) };
  const movedCount = draft.tags.size;
  store.write("tag-directory-overrides", overrides);
  if (settings.includePaths?.length || settings.excludePaths?.length) {
    batch = [];
    hasReviewBatch = false;
  }
  picker.close();
  await refreshDirectory();
  const branch = directory.find(node => node.name === path[0])?.children.find(node => node.name === path[1]);
  if (branch) {
    byId("tree-query").value = "";
    expandedGroups.add(JSON.stringify([path[0]]));
    selectDirectory(branch.key, path);
  }
  showMessage("已整理 " + movedCount + " 个原始标签。");
});
byId("review-tab").addEventListener("click", () => switchMode("review"));
byId("browse-tab").addEventListener("click", () => switchMode("browse"));
byId("browse-review").addEventListener("click", () => {
  if (!browseScope.names.length || !canLeaveNote()) return;
  reviewCategory = browseScope;
  savedReview = null;
  switchMode("review", false);
  renderReviewScope();
  loadView();
});
byId("review-reset-scope").addEventListener("click", () => {
  if (!canLeaveNote()) return;
  reviewCategory = null;
  renderReviewScope();
  loadView();
});
byId("more").addEventListener("click", async event => {
  const button = byId("more");
  button.disabled = true;
  button.textContent = "正在加载…";
  try {
    const firstNew = await loadView(true);
    if (mode === "browse" && (event.detail === 0 || button.hidden)) firstNew?.focus({ preventScroll: true });
  } finally {
    button.disabled = false;
    button.textContent = "加载更多";
  }
});
byId("close").addEventListener("click", () => mainPreview.dialog.close());
mainPreview.dialog.addEventListener("close", () => {
  if (!mainPreview.dialog.open) browsePreview = null;
});
byId("preview-previous").addEventListener("click", () => moveBrowsePreview(-1));
byId("preview-next").addEventListener("click", () => moveBrowsePreview(1));
mainPreview.dialog.addEventListener("keydown", event => {
  if (!browsePreview || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !document.getSelection()?.isCollapsed) return;
  const target = event.key === "ArrowLeft" ? "preview-previous" : event.key === "ArrowRight" ? "preview-next" : null;
  if (target && !byId(target).disabled) {
    event.preventDefault();
    byId(target).click();
  }
});
byId("xiaobu-open").addEventListener("click", () => {
  const card = batch[index];
  if (mode === "review" && card?.url) openXiaobu(currentDetail?.url ? currentDetail : card);
});
byId("xiaobu-general").addEventListener("click", () => openXiaobu());
byId("sync").addEventListener("click", async () => {
  byId("sync").disabled = true;
  try { await api("sync", {}); await readStatus(); }
  catch (error) {
    byId("sync").disabled = false;
    showMessage(error.message);
  }
});
byId("previous").addEventListener("click", () => { if (index > 0 && canLeaveNote()) { index--; renderCard(); } });
byId("next").addEventListener("click", () => {
  if (!batch[index] || !canLeaveNote()) return;
  if (index + 1 < batch.length) {
    index++;
    renderCard();
  } else if (reviewComplete) loadView();
  else {
    reviewComplete = true;
    rememberReview();
    renderReviewControls();
  }
});
byId("organize-skip").addEventListener("click", skipCurrentCard);
byId("quick-skip").addEventListener("click", skipCurrentCard);
byId("undo-skip").addEventListener("click", () => {
  if (!skippedCard || !canLeaveNote()) return;
  const { card, index: position, complete } = skippedCard;
  batch.splice(position, 0, card);
  index = position;
  reviewComplete = complete;
  clearSkipUndo();
  renderCard();
  byId("quick-skip").focus({ preventScroll: true });
});
byId("organize-edit").addEventListener("click", () => {
  if (currentDetail?.type !== "plain_text" || !currentDetail.revision || !canLeaveNote()) return;
  ++viewRequest;
  if (editingTags) setTagEditor(false);
  byId("organize-body").value = currentDetail.body;
  updateBodyCount();
  byId("organize-status").textContent = "";
  changeEditMode(true);
  byId("organize-body").focus();
});
byId("organize-body").addEventListener("input", updateBodyCount);
byId("organize-tags").addEventListener("click", () => {
  if (!currentDetail?.tag_revision || !canLeaveNote()) return;
  ++viewRequest;
  byId("organize-status").textContent = "";
  tagDraft = { add: new Set(), remove: new Set() };
  byId("tag-edit-input").value = "";
  setTagEditor(true);
  renderOrganizerTags(currentDetail);
  renderOrganizerTagTree();
  byId("tag-edit-tree").scrollTop = 0;
  byId("tag-edit-input").focus();
});
byId("tag-edit-input").addEventListener("input", () => {
  organizeVisibleLeaves.clear();
  renderOrganizerTagTree();
  byId("tag-edit-tree").scrollTop = 0;
});
byId("tag-edit-input").addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.isComposing) event.preventDefault();
});
byId("tag-edit-add").addEventListener("click", () => {
  const input = byId("tag-edit-input");
  if (changingNote || byId("tag-edit-add").hidden) return;
  tagDraft.add.add(input.value.trim());
  input.value = "";
  renderOrganizerTags(currentDetail);
  renderOrganizerTagTree();
  input.focus();
});
byId("tag-edit-cancel").addEventListener("click", () => {
  if (changingNote) return;
  setTagEditor(false);
  renderOrganizer(currentDetail);
  byId("organize-tags").focus();
});
byId("tag-edit-form").addEventListener("submit", event => {
  event.preventDefault();
  if (!editingTags || changingNote) return;
  const add = [...tagDraft.add];
  const remove = [...tagDraft.remove];
  if (!add.length && !remove.length) return;
  const payload = { id: currentDetail.id, tag_revision: currentDetail.tag_revision, add, remove };
  if (!remove.length) {
    saveTagDraft(payload);
    return;
  }
  pendingTagChange = { ...payload, confirm_remove_note_id: currentDetail.id };
  const removed = currentDetail.tag_details.filter(tag => tagDraft.remove.has(tag.id)).map(tag => tag.name);
  byId("tag-confirm-note").textContent = "笔记 · " + currentDetail.title;
  byId("tag-confirm-changes").textContent = "移除：" + removed.join("、") + (add.length ? "。新增：" + add.join("、") : "");
  tagConfirm.returnValue = "cancel";
  tagConfirm.showModal();
});
tagConfirm.addEventListener("close", () => {
  const change = pendingTagChange;
  pendingTagChange = null;
  if (tagConfirm.returnValue === "save" && editingTags && !changingNote && change?.id === currentDetail?.id) saveTagDraft(change);
});
byId("organize-cancel").addEventListener("click", () => {
  if (changingNote) return;
  changeEditMode(false);
  renderOrganizer(currentDetail);
  byId("organize-edit").focus();
});
byId("organize-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!editingNote || changingNote) return;
  const draft = byId("organize-body");
  if (!draft.value.trim()) {
    byId("organize-status").textContent = "笔记正文不能为空。";
    return;
  }
  changingNote = true;
  draft.readOnly = true;
  byId("organize-save").disabled = byId("organize-cancel").disabled = true;
  byId("organize-status").textContent = "正在保存到得到大脑…";
  try {
    const { note } = await api("note/update", { id: currentDetail.id, revision: currentDetail.revision, body: draft.value });
    currentDetail = note;
    batch[index] = { ...batch[index], preview: note.body.slice(0, 180) };
    changeEditMode(false);
    if (!inlineReviewEditor.matches) displayNote(byId("note"), note);
    renderOrganizer(note, "已保存到得到大脑。");
    byId("organize-edit").focus();
  } catch (error) {
    byId("organize-status").textContent = error.message;
  } finally {
    changingNote = false;
    draft.readOnly = false;
    byId("organize-save").disabled = byId("organize-cancel").disabled = false;
  }
});
byId("organize-trash").addEventListener("click", () => {
  if (!currentDetail || !canLeaveNote()) return;
  ++viewRequest;
  trashTarget = currentDetail.id;
  byId("trash-note-title").textContent = "原笔记 · " + currentDetail.title;
  trashConfirm.returnValue = "cancel";
  trashConfirm.showModal();
});
trashConfirm.addEventListener("close", async () => {
  const id = trashTarget;
  trashTarget = null;
  if (!id || trashConfirm.returnValue !== "trash" || currentDetail?.id !== id || changingNote) return;
  changingNote = true;
  byId("organize-trash").disabled = true;
  byId("organize-status").textContent = "正在移入得到大脑回收站…";
  try {
    await api("note/trash", { id, confirm_note_id: id });
    clearSkipUndo();
    removeCurrentCard("已移入得到大脑回收站。");
    readStatus();
  } catch (error) {
    renderOrganizer(currentDetail, error.message);
  } finally {
    changingNote = false;
  }
});
async function openInsightGuide() {
  if (!activePerspective) return;
  const request = ++insightDialogRequest;
  const guide = byId("insight-guide-text");
  const message = byId("insight-dialog-message");
  byId("insight-report").hidden = byId("insight-history").hidden = byId("insight-history-back").hidden = guide.hidden = true;
  byId("insight-dialog-tools").hidden = true;
  guide.textContent = "";
  byId("insight-dialog-title").textContent = "洞察提示词";
  message.textContent = "正在读取提示词…";
  insightDialog.showModal();
  insightDialogBody.scrollTop = 0;
  try {
    const result = await api("insight-guide", { perspective: activePerspective });
    if (!insightDialog.open || request !== insightDialogRequest) return;
    message.textContent = "";
    guide.textContent = result.text;
    guide.hidden = false;
  } catch (error) {
    if (insightDialog.open && request === insightDialogRequest) message.textContent = error.message;
  }
}
byId("insight-guide").addEventListener("click", openInsightGuide);
byId("insight-history-open").addEventListener("click", () => openInsightHistory());
byId("insight-history-back").addEventListener("click", () => openInsightHistory(true));
byId("insight-history-more").addEventListener("click", () => loadInsightHistory(true));
desktopReview.addEventListener("change", () => {
  placeInsightReport();
});
inlineReviewEditor.addEventListener("change", placeReviewEditor);
perspectiveSelect.addEventListener("change", () => {
  activePerspective = [...systemPerspectives, ...perspectiveSettings.custom].find(view => view.id === perspectiveSelect.value);
  renderPerspectiveSelect();
});
byId("perspective-default").addEventListener("click", () => {
  perspectiveSettings.defaultId = activePerspective.id;
  storePerspectives();
  perspectiveSelect.focus();
});
byId("perspective-edit").addEventListener("click", openPerspectiveEditor);
byId("perspective-cancel").addEventListener("click", () => perspectiveEditor.close());
for (const id of ["perspective-name", "perspective-instruction"]) {
  byId(id).addEventListener("input", event => event.target.setCustomValidity(""));
}
byId("perspective-form").addEventListener("submit", event => {
  event.preventDefault();
  const name = byId("perspective-name");
  const instruction = byId("perspective-instruction");
  for (const field of [name, instruction]) {
    if (field.value.trim()) continue;
    field.setCustomValidity("请先填写内容。");
    field.reportValidity();
    return;
  }
  const id = event.submitter?.id !== "perspective-copy" && editedPerspectiveId
    ? editedPerspectiveId : "custom-" + crypto.randomUUID();
  activePerspective = { id, name: name.value.trim(), instruction: instruction.value.trim() };
  const saved = perspectiveSettings.custom.findIndex(view => view.id === id);
  if (saved < 0) perspectiveSettings.custom.push(activePerspective);
  else perspectiveSettings.custom[saved] = activePerspective;
  if (byId("perspective-save-default").checked) perspectiveSettings.defaultId = id;
  storePerspectives();
  perspectiveEditor.close();
});
function requestInsight(note, filters, fromPreview = false) {
  if (!note || !activePerspective || generationKey) return;
  pendingInsight = { id: note.id, noteTitle: note.title, filters, perspective: activePerspective,
    key: insightKey(note, filters), fromPreview };
  byId("model-perspective").textContent = note.title + " · " + activePerspective.name;
  modelConsent.returnValue = "cancel";
  modelConsent.showModal();
}

byId("generate").addEventListener("click", () => requestInsight(currentDetail || batch[index], appliedFilters));
byId("preview-insight").addEventListener("click", () => {
  const target = previewInsightTarget();
  if (!target) return;
  const existing = insights.get(target.key);
  if (existing?.conclusion) openInsightReport(existing);
  else requestInsight(target.note, target.filters, true);
});
modelConsent.addEventListener("close", async () => {
  const request = pendingInsight;
  pendingInsight = null;
  if (modelConsent.returnValue !== "send" || !request || generationKey) return;
  const { key, noteTitle, fromPreview, ...payload } = request;
  generationKey = key;
  insights.delete(key);
  renderInsight();
  try {
    const result = await api("insight", payload);
    insights.set(key, result.conclusion ? { ...result, note_title: noteTitle, perspectiveName: payload.perspective.name }
      : { message: "这轮没有找到能相互佐证的笔记。可以换个视角或换一张再试。" });
  } catch (error) {
    insights.set(key, { message: error.message });
  } finally {
    generationKey = null;
    renderInsight();
    const report = insights.get(key);
    if (fromPreview && report?.conclusion && mainPreview.dialog.open
        && document.querySelectorAll("dialog[open]").length === 1 && previewInsightTarget()?.key === key) {
      openInsightReport(report);
    }
  }
});
placeReviewEditor();
renderInsight();
renderReviewScope();
loadPerspectives();
readStatus();
