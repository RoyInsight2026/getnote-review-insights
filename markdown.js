const markdownElements = new Set([
  "P", "BR", "BLOCKQUOTE", "HR", "PRE", "CODE", "EM", "STRONG", "DEL",
  "H1", "H2", "H3", "H4", "H5", "H6", "OL", "UL", "LI",
  "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "A",
]);
const blockedMarkdownElements = new Set([
  "SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH",
  "LINK", "META", "BASE", "TEMPLATE",
]);

function webLink(target) {
  if (!target || !/^https?:\/\//i.test(target)) return null;
  try {
    const url = new URL(target);
    if (!url.username && !url.password) return url.href;
  } catch {}
  return null;
}

function externalMarkdownLink(target, text) {
  const href = webLink(target);
  const link = document.createElement(href ? "a" : "span");
  if (href) {
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  if (text) link.textContent = text;
  return link;
}

function renderNoteMarkdown(container, content) {
  if (typeof content !== "string") return;
  if (!window.marked) {
    container.textContent = content;
    return;
  }
  const inert = document.createElement("template");
  try {
    inert.innerHTML = window.marked.parse(content, { gfm: true, breaks: true });
  } catch {
    container.textContent = content;
    return;
  }
  function copyNodes(nodes, into) {
    for (const node of nodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        into.append(document.createTextNode(node.textContent));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || blockedMarkdownElements.has(node.tagName)) continue;
      const tag = node.tagName;
      if (tag === "IMG") {
        into.append(externalMarkdownLink(node.getAttribute("src"), node.getAttribute("alt") || "打开图片"));
        continue;
      }
      if (tag === "INPUT" && node.getAttribute("type") === "checkbox") {
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.disabled = true;
        checkbox.checked = node.hasAttribute("checked");
        into.append(checkbox);
        continue;
      }
      if (!markdownElements.has(tag)) {
        copyNodes(node.childNodes, into);
        continue;
      }
      const output = tag === "A"
        ? externalMarkdownLink(node.getAttribute("href"))
        : document.createElement(tag.toLowerCase());
      if (tag === "OL" && /^\d{1,8}$/.test(node.getAttribute("start") || "")) {
        output.start = Number(node.getAttribute("start"));
      }
      copyNodes(node.childNodes, output);
      into.append(output);
    }
  }
  copyNodes(inert.content.childNodes, container);
}
