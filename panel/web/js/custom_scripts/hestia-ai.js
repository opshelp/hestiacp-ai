/* HestiaCP AI — Upgrade-safe Inbuilt Chat & MCP Panel UI.
 * Loaded automatically by HestiaCP from /usr/local/hestia/web/js/custom_scripts/.
 * Only mounts on authenticated panel pages (#token element present).
 * Reads brandName, chatEnabled, and docsUrl dynamically from /hestia-ai/tokens.php.
 */
(function () {
	"use strict";

	var TOKENS_API = "/hestia-ai/tokens.php";
	var CHAT_API = "/hestia-ai/chat.php";
	var DOCS_URL_FALLBACK = "https://github.com/opshelp/hestiacp-mcp#readme";

	var LLM_PRESETS = {
		openrouter: {
			label: "OpenRouter (Gemini)",
			baseUrl: "https://openrouter.ai/api/v1",
			model: "google/gemini-3.8-flash"
		},
		deepseek: {
			label: "OpenRouter (DeepSeek)",
			baseUrl: "https://openrouter.ai/api/v1",
			model: "deepseek/deepseek-v4.1-flash"
		},
		openai: {
			label: "OpenAI",
			baseUrl: "https://api.openai.com/v1",
			model: "gpt-6.1-terra"
		},
		gemini: {
			label: "Google Gemini",
			baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
			model: "gemini-3.8-flash"
		},
		ollama: {
			label: "Local Ollama",
			baseUrl: "http://127.0.0.1:11434/v1",
			model: "qwen3:8b"
		}
	};

	function getCsrfToken() {
		var el = document.getElementById("token");
		return el ? el.getAttribute("token") || "" : "";
	}

	function escapeHtml(str) {
		return String(str)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;")
			.replace(/'/g, "&#39;");
	}

	function renderInlineMarkdown(escaped) {
		return escaped
			.replace(/`([^`]+)`/g, '<code class="hai-ic">$1</code>')
			.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
			.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
	}

	function renderMarkdown(raw) {
		var text = String(raw || "");
		if (!text) return "";
		var codeBlocks = [];
		var placeholderText = text.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, function (_m, _lang, code) {
			var idx = codeBlocks.length;
			codeBlocks.push('<pre class="hai-code"><code>' + escapeHtml(code.replace(/\n$/, "")) + "</code></pre>");
			return "\n@@CODEBLOCK_" + idx + "@@\n";
		});

		var lines = placeholderText.split("\n");
		var html = [];
		var inUl = false;
		var inOl = false;
		var tableRows = [];

		function closeLists() {
			if (inUl) {
				html.push("</ul>");
				inUl = false;
			}
			if (inOl) {
				html.push("</ol>");
				inOl = false;
			}
		}

		function flushTable() {
			if (tableRows.length === 0) return;
			var rows = tableRows.slice();
			tableRows = [];
			if (rows.length >= 2 && /^\|?[\s:|-]+\|?$/.test(rows[1])) {
				var headerCells = rows[0].replace(/^\||\|$/g, "").split("|").map(function (c) {
					return "<th>" + renderInlineMarkdown(escapeHtml(c.trim())) + "</th>";
				}).join("");
				var bodyRows = rows.slice(2).map(function (r) {
					var cells = r.replace(/^\||\|$/g, "").split("|").map(function (c) {
						return "<td>" + renderInlineMarkdown(escapeHtml(c.trim())) + "</td>";
					}).join("");
					return "<tr>" + cells + "</tr>";
				}).join("");
				html.push('<div class="hai-table-wrap"><table class="hai-table"><thead><tr>' + headerCells + "</tr></thead><tbody>" + bodyRows + "</tbody></table></div>");
			} else {
				rows.forEach(function (r) {
					html.push("<p>" + renderInlineMarkdown(escapeHtml(r)) + "</p>");
				});
			}
		}

		for (var i = 0; i < lines.length; i++) {
			var trimmed = lines[i].trim();

			if (trimmed.indexOf("|") >= 0 && trimmed.split("|").length >= 3) {
				closeLists();
				tableRows.push(trimmed);
				continue;
			}
			flushTable();

			var cbMatch = trimmed.match(/^@@CODEBLOCK_(\d+)@@$/);
			if (cbMatch) {
				closeLists();
				html.push(codeBlocks[Number(cbMatch[1])]);
				continue;
			}

			if (!trimmed) {
				closeLists();
				continue;
			}

			var hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
			if (hMatch) {
				closeLists();
				var level = Math.min(4, Math.max(3, hMatch[1].length + 1));
				html.push("<h" + level + ' class="hai-h">' + renderInlineMarkdown(escapeHtml(hMatch[2])) + "</h" + level + ">");
				continue;
			}

			var ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
			if (ulMatch) {
				if (inOl) {
					html.push("</ol>");
					inOl = false;
				}
				if (!inUl) {
					html.push('<ul class="hai-list">');
					inUl = true;
				}
				html.push("<li>" + renderInlineMarkdown(escapeHtml(ulMatch[1])) + "</li>");
				continue;
			}

			var olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
			if (olMatch) {
				if (inUl) {
					html.push("</ul>");
					inUl = false;
				}
				if (!inOl) {
					html.push('<ol class="hai-list">');
					inOl = true;
				}
				html.push("<li>" + renderInlineMarkdown(escapeHtml(olMatch[1])) + "</li>");
				continue;
			}

			closeLists();
			html.push("<p>" + renderInlineMarkdown(escapeHtml(trimmed)) + "</p>");
		}

		flushTable();
		closeLists();
		return html.join("");
	}

	function injectStyles() {
		if (document.getElementById("hestia-ai-styles")) return;
		var style = document.createElement("style");
		style.id = "hestia-ai-styles";
		style.textContent = [
			".hai-fab{position:fixed;right:22px;bottom:max(22px,env(safe-area-inset-bottom));z-index:9998;width:54px;height:54px;border-radius:999px;border:1px solid var(--hestia-ai-action-border,var(--oh-action-border,rgba(32,119,111,.65)));background:var(--hestia-ai-action,var(--oh-action,#135d56));color:var(--hestia-ai-action-fg,var(--oh-action-fg,#ffffff));display:inline-flex;align-items:center;justify-content:center;font-size:21px;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.34);transition:transform .16s ease,background-color .16s ease,box-shadow .16s ease;}",
			".hai-fab:hover{transform:translateY(-2px);background:var(--hestia-ai-action-hover,var(--oh-action-hover,#176d65));box-shadow:0 12px 28px rgba(0,0,0,.42);}",
			".hai-fab:focus-visible{outline:2px solid var(--hestia-ai-primary,var(--oh-primary,#72b8ae));outline-offset:3px;}",
			".hai-fab.is-hidden{display:none;}",
			".hai-backdrop{position:fixed;inset:0;z-index:9999;background:rgba(10,14,14,.55);display:none;align-items:center;justify-content:center;padding:16px;}",
			".hai-backdrop.is-open{display:flex;}",
			".hai-backdrop.is-drawer{padding:0;justify-content:flex-end;align-items:stretch;}",
			".hai-dialog{width:100%;max-width:680px;max-height:90vh;display:flex;flex-direction:column;overflow:hidden;border-radius:10px;border:1px solid var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.28)));background:var(--hestia-ai-surface,var(--oh-surface,#181b1a));color:var(--hestia-ai-text,var(--oh-text,#eceeed));box-shadow:0 20px 48px rgba(0,0,0,.38);font-family:inherit;}",
			".hai-backdrop.is-drawer .hai-dialog{max-width:560px;height:100dvh;max-height:100dvh;border-radius:0;border-top:0;border-right:0;border-bottom:0;}",
			".hai-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 18px;border-bottom:1px solid var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.22)));flex-shrink:0;}",
			".hai-head h2{margin:0;font-size:16px;font-weight:600;display:flex;align-items:center;gap:8px;flex-wrap:wrap;}",
			".hai-badge{font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;background:rgba(15,92,86,.2);color:var(--hestia-ai-primary,var(--oh-primary,#72b8ae));border:1px solid rgba(114,184,174,.35);}",
			".hai-close{background:none;border:0;color:inherit;font-size:22px;line-height:1;cursor:pointer;padding:2px 6px;opacity:.75;}",
			".hai-close:hover{opacity:1;}",
			".hai-tabs{display:none;gap:4px;padding:8px 18px;border-bottom:1px solid var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.22)));background:var(--oh-bg-subtle,rgba(255,255,255,.02));flex-shrink:0;}",
			".hai-tabs.is-visible{display:flex;}",
			".hai-tab{padding:6px 12px;border-radius:6px;border:1px solid transparent;background:transparent;color:inherit;font-size:13px;font-weight:600;cursor:pointer;opacity:.72;}",
			".hai-tab:hover{opacity:1;}",
			".hai-tab.is-active{opacity:1;background:rgba(15,92,86,.2);color:var(--hestia-ai-primary,var(--oh-primary,#72b8ae));border-color:rgba(114,184,174,.38);}",
			".hai-pane{display:none;flex:1;min-height:0;overflow:auto;-webkit-overflow-scrolling:touch;}",
			".hai-pane.is-active{display:flex;flex-direction:column;}",
			".hai-body{padding:16px 18px;display:flex;flex-direction:column;gap:14px;font-size:14px;line-height:1.5;}",
			".hai-card{border:1px solid var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.22)));border-radius:8px;padding:12px 14px;background:var(--oh-bg-subtle,rgba(255,255,255,.02));}",
			".hai-label{display:block;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;opacity:.75;margin-bottom:6px;}",
			".hai-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;}",
			".hai-input,.hai-select,.hai-textarea{flex:1;min-width:120px;padding:8px 10px;border-radius:6px;border:1px solid var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.3)));background:var(--hestia-ai-bg,var(--oh-bg,#111212));color:inherit;font-size:13px;font-family:inherit;}",
			".hai-textarea{resize:none;min-height:42px;max-height:140px;line-height:1.45;}",
			".hai-btn{padding:8px 14px;border-radius:6px;border:1px solid var(--hestia-ai-action-border,var(--oh-action-border,transparent));background:var(--hestia-ai-action,var(--oh-action,#135d56));color:var(--hestia-ai-action-fg,var(--oh-action-fg,#ffffff));font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap;}",
			".hai-btn:hover:not(:disabled){background:var(--hestia-ai-action-hover,var(--oh-action-hover,#176d65));}",
			".hai-btn:disabled{opacity:.5;cursor:not-allowed;}",
			".hai-btn-sm{padding:5px 10px;font-size:12px;}",
			".hai-btn-ghost{background:transparent;color:inherit;border-color:var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.35)));}",
			".hai-btn-ghost:hover:not(:disabled){background:rgba(128,128,128,.12);}",
			".hai-btn-danger{background:transparent;color:#e06c60;border-color:rgba(224,108,96,.45);padding:5px 10px;font-size:12px;}",
			".hai-btn-danger:hover:not(:disabled){background:rgba(224,108,96,.12);}",
			".hai-btn-danger-solid{background:#b93b30;color:#fff;border-color:#b93b30;}",
			".hai-btn-danger-solid:hover:not(:disabled){background:#9c3027;}",
			".hai-code{margin:6px 0 0;padding:10px 12px;border-radius:6px;background:#0c0e0e;color:#d6e4e1;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,monospace;font-size:12px;overflow-x:auto;white-space:pre;}",
			".hai-ic{padding:1px 5px;border-radius:4px;background:rgba(128,128,128,.18);font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,monospace;font-size:12px;}",
			".hai-alert{padding:10px 12px;border-radius:6px;font-size:13px;border:1px solid rgba(114,184,174,.45);background:rgba(15,92,86,.16);}",
			".hai-err{border-color:rgba(224,108,96,.55);background:rgba(224,108,96,.12);color:#f3a39a;}",
			".hai-table{width:100%;border-collapse:collapse;font-size:12.5px;}",
			".hai-table th,.hai-table td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.18)));word-break:normal;overflow-wrap:anywhere;}",
			".hai-table th,.hai-table td:first-child,.hai-nowrap{white-space:nowrap;}",
			".hai-table-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch;margin:6px 0;}",
			".hai-muted{opacity:.72;font-size:12px;}",
			".hai-foot-line{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
			".hai-toolbar{display:flex;gap:6px;align-items:center;padding:10px 16px;border-bottom:1px solid var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.2)));flex-wrap:wrap;flex-shrink:0;}",
			".hai-messages{flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:14px 16px;display:flex;flex-direction:column;gap:12px;}",
			".hai-msg{max-width:94%;padding:10px 13px;border-radius:9px;font-size:13.5px;line-height:1.5;overflow-wrap:break-word;}",
			".hai-msg p{margin:0 0 8px;}.hai-msg p:last-child{margin-bottom:0;}",
			".hai-msg-user{align-self:flex-end;background:var(--hestia-ai-action,var(--oh-action,#135d56));color:var(--hestia-ai-action-fg,var(--oh-action-fg,#ffffff));border:1px solid var(--hestia-ai-action-border,var(--oh-action-border,rgba(32,119,111,.55)));border-bottom-right-radius:3px;}",
			".hai-msg-assistant{align-self:flex-start;width:100%;max-width:100%;background:var(--oh-bg-subtle,rgba(255,255,255,.03));border:1px solid var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.2)));border-bottom-left-radius:3px;}",
			".hai-tools-details{margin-bottom:8px;}",
			".hai-tools-summary{display:inline-flex;align-items:center;gap:6px;font-size:12px;opacity:.75;cursor:pointer;list-style:none;user-select:none;padding:2px 0;}",
			".hai-tools-summary::-webkit-details-marker{display:none;}",
			".hai-tools-summary:hover{opacity:1;}",
			".hai-tools-summary.is-warn{color:#e06c60;opacity:.92;}",
			".hai-tools-caret{display:inline-block;font-size:10px;transition:transform .15s ease;}",
			".hai-tools-details[open] .hai-tools-caret{transform:rotate(90deg);}",
			".hai-tools{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;}",
			".hai-tool-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:999px;font-size:11.5px;font-family:'IBM Plex Mono',ui-monospace,monospace;border:1px solid var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.28)));background:var(--hestia-ai-bg,var(--oh-bg,#111212));opacity:.9;}",
			".hai-tool-pill.is-ok{border-color:rgba(77,179,136,.45);color:#4db388;}",
			".hai-tool-pill.is-err{border-color:rgba(224,108,96,.5);color:#e06c60;}",
			".hai-confirm{border:1px solid rgba(224,108,96,.6);background:rgba(185,59,48,.1);border-radius:8px;padding:12px;display:flex;flex-direction:column;gap:8px;}",
			".hai-confirm-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;font-weight:600;color:#f3a39a;}",
			".hai-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;}",
			".hai-chip{padding:6px 10px;border-radius:999px;border:1px solid var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.3)));background:transparent;color:inherit;font-size:12.5px;cursor:pointer;text-align:left;}",
			".hai-chip:hover{border-color:var(--hestia-ai-primary,var(--oh-primary,#72b8ae));color:var(--hestia-ai-primary,var(--oh-primary,#72b8ae));}",
			".hai-composer{padding:12px 16px max(12px,env(safe-area-inset-bottom));border-top:1px solid var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.22)));display:flex;flex-direction:column;gap:8px;flex-shrink:0;background:var(--hestia-ai-surface,var(--oh-surface,#181b1a));}",
			".hai-h{margin:8px 0 4px;font-size:14px;font-weight:600;}",
			".hai-list{margin:4px 0 8px;padding-left:20px;}",
			".hai-list li{margin:2px 0;}",
			".hai-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;}",
			".hai-pkg-grid{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;}",
			".hai-pkg-opt{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:6px;border:1px solid var(--hestia-ai-border,var(--oh-border,rgba(128,128,128,.3)));background:var(--hestia-ai-bg,var(--oh-bg,#111212));font-size:12.5px;cursor:pointer;user-select:none;}",
			".hai-pkg-opt:hover{border-color:var(--hestia-ai-primary,var(--oh-primary,#72b8ae));}",
			"@media (max-width:520px){" +
				".hai-backdrop.is-drawer .hai-dialog,.hai-dialog{width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;border-radius:0;border:0;}" +
				".hai-backdrop{padding:0;}" +
				".hai-head{padding:10px 14px;}" +
				".hai-tabs{padding:6px 14px;}" +
				".hai-body{padding:12px 14px;gap:10px;}" +
				".hai-toolbar{padding:8px 12px;gap:6px;}" +
				"#hai-chat-sessions{flex:1 1 100%;min-width:0;}" +
				"#hai-chat-mode{flex:1 1 auto !important;min-width:0;}" +
				"#hai-mcp-mode-in{flex:1 1 100% !important;width:100%;}" +
				"#hai-mcp-create-btn{flex:1 1 100% !important;width:100%;}" +
				".hai-messages{padding:10px 12px;gap:10px;}" +
				".hai-composer{padding:8px 12px max(10px,env(safe-area-inset-bottom));gap:6px;}" +
				".hai-input,.hai-select,.hai-textarea{font-size:16px;}" +
				".hai-kbd-hint,.hai-col-date{display:none;}" +
				".hai-table{font-size:12px;}" +
				".hai-table th,.hai-table td{padding:5px 6px;}" +
				".hai-grid{grid-template-columns:1fr;}" +
				".hai-fab{right:16px;bottom:max(16px,env(safe-area-inset-bottom));width:48px;height:48px;font-size:19px;}" +
			"}"
		].join("");
		document.head.appendChild(style);
	}

	function buildSnippet(mcpUrl, token) {
		var tok = token || "<YOUR_SCOPED_TOKEN>";
		return JSON.stringify(
			{
				mcpServers: {
					hestiacp: {
						url: mcpUrl,
						headers: { Authorization: "Bearer " + tok }
					}
				}
			},
			null,
			2
		);
	}

	function buildSetupPrompt(mcpUrl, token, user, mode) {
		var snippet = buildSnippet(mcpUrl, token);
		return [
			"Connect to my HestiaCP account (" + (user || "account") + ", " + (mode || "readonly") + " mode) using Streamable HTTP MCP:",
			"",
			"- Endpoint URL: " + mcpUrl,
			"- Auth header: Authorization: Bearer " + token,
			"",
			"MCP client config JSON:",
			"```json",
			snippet,
			"```"
		].join("\n");
	}

	function parseJsonResponse(r) {
		return r.text().then(function (txt) {
			try {
				return JSON.parse(txt);
			} catch (_e) {
				return { ok: false, error: "Unexpected response (HTTP " + r.status + "). Reload the panel and retry." };
			}
		});
	}

	function copyToClipboard(text) {
		if (navigator.clipboard && navigator.clipboard.writeText) {
			return new Promise(function (resolve) {
				var settled = false;
				var timer = setTimeout(function () {
					if (settled) return;
					settled = true;
					resolve(fallbackCopyText(text));
				}, 500);
				navigator.clipboard.writeText(text).then(function () {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					resolve(true);
				}).catch(function () {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					resolve(fallbackCopyText(text));
				});
			});
		}
		return Promise.resolve(fallbackCopyText(text));
	}

	function fallbackCopyText(text) {
		try {
			var ta = document.createElement("textarea");
			ta.value = text;
			ta.setAttribute("readonly", "");
			ta.style.position = "fixed";
			ta.style.opacity = "0";
			document.body.appendChild(ta);
			ta.select();
			var ok = document.execCommand("copy");
			document.body.removeChild(ta);
			return Boolean(ok);
		} catch (_e) {
			return false;
		}
	}

	function copyText(text, btn) {
		copyToClipboard(text).then(function (ok) {
			if (!ok || !btn) return;
			var prev = btn.textContent;
			btn.textContent = "Copied";
			setTimeout(function () {
				btn.textContent = prev;
			}, 1600);
		});
	}

	function init() {
		var csrf = getCsrfToken();
		if (!csrf) return; // Never mount on /login/ or unauthenticated pages.

		if (document.getElementById("hestia-ai-trigger")) return;

		injectStyles();

		var fab = document.createElement("button");
		fab.type = "button";
		fab.id = "hestia-ai-trigger";
		fab.className = "hai-fab";
		fab.title = "AI Assistant & MCP";
		fab.setAttribute("aria-label", "Open AI Assistant & MCP");
		fab.innerHTML = '<i id="hestia-ai-trigger-icon" class="fas fa-comments" aria-hidden="true"></i>';
		document.body.appendChild(fab);

		var backdrop = document.createElement("div");
		backdrop.className = "hai-backdrop";
		backdrop.id = "hestia-ai-modal";
		backdrop.innerHTML =
			'<div class="hai-dialog" role="dialog" aria-modal="true" aria-labelledby="hai-title">' +
			'<div class="hai-head">' +
			'<h2 id="hai-title"><span id="hai-brand">HestiaCP AI</span> <span id="hai-scope-badge" class="hai-badge">Loading...</span></h2>' +
			'<button type="button" class="hai-close" aria-label="Close">&times;</button>' +
			"</div>" +
			'<div class="hai-tabs" id="hai-tabs">' +
			'<button type="button" class="hai-tab" data-tab="chat" id="hai-tab-btn-chat">Chat</button>' +
			'<button type="button" class="hai-tab" data-tab="mcp" id="hai-tab-btn-mcp">MCP</button>' +
			'<button type="button" class="hai-tab" data-tab="settings" id="hai-tab-btn-settings" style="display:none;">Settings</button>' +
			"</div>" +
			'<div class="hai-pane" id="hai-pane-chat">' +
			'<div class="hai-toolbar">' +
			'<select id="hai-chat-sessions" class="hai-select" style="min-width:150px;" aria-label="Chat thread"></select>' +
			'<button type="button" id="hai-chat-new" class="hai-btn hai-btn-ghost hai-btn-sm">New</button>' +
			'<button type="button" id="hai-chat-del" class="hai-btn hai-btn-danger" title="Delete current thread" style="display:none;">Delete</button>' +
			'<select id="hai-chat-mode" class="hai-select" style="flex:0 0 118px;" aria-label="Chat permission mode"></select>' +
			"</div>" +
			'<div id="hai-chat-error" class="hai-alert hai-err" style="display:none;margin:10px 16px 0;"></div>' +
			'<div id="hai-chat-messages" class="hai-messages"></div>' +
			'<div class="hai-composer">' +
			'<div class="hai-row" style="align-items:flex-end;">' +
			'<textarea id="hai-chat-input" class="hai-textarea" rows="2" placeholder="Ask about your sites, DNS, mail, databases, logs, or backups..."></textarea>' +
			'<button type="button" id="hai-chat-send" class="hai-btn">Send</button>' +
			'<button type="button" id="hai-chat-stop" class="hai-btn hai-btn-danger" style="display:none;">Stop</button>' +
			"</div>" +
			'<div class="hai-row" style="justify-content:space-between;flex-wrap:nowrap;">' +
			'<span id="hai-chat-foot" class="hai-muted hai-foot-line">Powered by hestiacp-mcp</span>' +
			'<span class="hai-muted hai-kbd-hint" style="flex-shrink:0;">Enter to send · Shift+Enter newline</span>' +
			"</div>" +
			"</div>" +
			"</div>" +
			'<div class="hai-pane is-active" id="hai-pane-mcp">' +
			'<div class="hai-body">' +
			'<p style="margin:0;">Connect Claude, ChatGPT, Cursor, or any MCP client directly to your HestiaCP account. Click once to mint a scoped token and copy a ready-to-paste setup prompt.</p>' +
			'<div id="hai-mcp-error" class="hai-alert hai-err" style="display:none;"></div>' +
			'<div id="hai-mcp-fresh" class="hai-alert" style="display:none;"></div>' +
			'<div class="hai-card" style="display:flex;flex-direction:column;gap:10px;">' +
			'<span class="hai-label" style="margin:0;">Quick Connect</span>' +
			'<div class="hai-row">' +
			'<select id="hai-mcp-mode-in" class="hai-select" style="flex:0 0 140px;" aria-label="Token permission mode"></select>' +
			'<button type="button" id="hai-mcp-create-btn" class="hai-btn" style="flex:1;">Generate Token &amp; Copy Setup Prompt</button>' +
			"</div>" +
			"</div>" +
			'<details class="hai-card" id="hai-mcp-manual">' +
			'<summary class="hai-tools-summary" style="font-size:12.5px;opacity:.85;"><span class="hai-tools-caret">&#9654;</span> Manual setup details (label, endpoint URL &amp; JSON)</summary>' +
			'<div style="display:flex;flex-direction:column;gap:10px;margin-top:10px;">' +
			'<div><label class="hai-muted" for="hai-mcp-label-in">Optional Token Label</label><input id="hai-mcp-label-in" class="hai-input" style="width:100%;margin-top:4px;" maxlength="80" placeholder="e.g. Claude Desktop (optional)" /></div>' +
			'<div><label class="hai-muted" for="hai-mcp-url">Streamable HTTP Endpoint</label><div class="hai-row" style="margin-top:4px;"><input id="hai-mcp-url" class="hai-input" readonly value="" /><button type="button" id="hai-mcp-copy-url" class="hai-btn hai-btn-ghost hai-btn-sm">Copy URL</button></div></div>' +
			'<div><div class="hai-row" style="justify-content:space-between;margin-bottom:4px;"><span class="hai-muted">Client Config Snippet</span><button type="button" id="hai-mcp-copy-snippet" class="hai-btn hai-btn-ghost hai-btn-sm">Copy JSON</button></div><pre id="hai-mcp-snippet" class="hai-code"></pre></div>' +
			"</div>" +
			"</details>" +
			'<div class="hai-card">' +
			'<span class="hai-label">Your Active Tokens</span>' +
			'<div id="hai-mcp-tokens-wrap" class="hai-muted">Loading...</div>' +
			"</div>" +
			'<div class="hai-row" style="justify-content:space-between;">' +
			'<a id="hai-mcp-docs" href="' + escapeHtml(DOCS_URL_FALLBACK) + '" target="_blank" rel="noopener" style="color:var(--hestia-ai-primary,var(--oh-primary,#72b8ae));font-size:13px;">hestiacp-mcp documentation &rarr;</a>' +
			'<span class="hai-muted">Powered by open-source hestiacp-mcp</span>' +
			"</div>" +
			"</div>" +
			"</div>" +
			'<div class="hai-pane" id="hai-pane-settings">' +
			'<div class="hai-body">' +
			'<p style="margin:0;">Configure one server-wide OpenAI-compatible API key here — every allowed account gets inbuilt AI chat out of the box with no API key setup or key exposure. Every tool call runs through <strong>hestiacp-mcp</strong> with strict per-user isolation and human confirmation on destructive commands.</p>' +
			'<div id="hai-set-msg" class="hai-alert" style="display:none;"></div>' +
			'<div id="hai-set-err" class="hai-alert hai-err" style="display:none;"></div>' +
			'<div class="hai-card">' +
			'<span class="hai-label">Provider Presets</span>' +
			'<div class="hai-row">' +
			'<button type="button" class="hai-btn hai-btn-ghost hai-btn-sm" data-preset="openrouter">OpenRouter (Gemini)</button>' +
			'<button type="button" class="hai-btn hai-btn-ghost hai-btn-sm" data-preset="deepseek">OpenRouter (DeepSeek)</button>' +
			'<button type="button" class="hai-btn hai-btn-ghost hai-btn-sm" data-preset="openai">OpenAI</button>' +
			'<button type="button" class="hai-btn hai-btn-ghost hai-btn-sm" data-preset="gemini">Google Gemini</button>' +
			'<button type="button" class="hai-btn hai-btn-ghost hai-btn-sm" data-preset="ollama">Local Ollama</button>' +
			"</div>" +
			"</div>" +
			'<div class="hai-card" style="display:flex;flex-direction:column;gap:10px;">' +
			'<span class="hai-label" style="margin:0;">LLM Provider (OpenAI-Compatible)</span>' +
			'<div><label class="hai-muted" for="hai-set-baseurl">Base URL</label><input id="hai-set-baseurl" class="hai-input" style="width:100%;margin-top:4px;" placeholder="https://openrouter.ai/api/v1" /></div>' +
			'<div><label class="hai-muted" for="hai-set-apikey">API Key <span id="hai-set-keyhint"></span></label><input id="hai-set-apikey" type="password" autocomplete="new-password" class="hai-input" style="width:100%;margin-top:4px;" placeholder="Leave blank to keep existing key" />' +
			'<label class="hai-muted" style="display:inline-flex;align-items:center;gap:6px;margin-top:6px;"><input type="checkbox" id="hai-set-clearkey" /> Clear saved API key</label></div>' +
			'<div class="hai-grid">' +
			'<div><label class="hai-muted" for="hai-set-model">Primary Model</label><input id="hai-set-model" class="hai-input" style="width:100%;margin-top:4px;" placeholder="google/gemini-3.8-flash" /></div>' +
			'<div><label class="hai-muted" for="hai-set-fallback">Fallback Model (optional)</label><input id="hai-set-fallback" class="hai-input" style="width:100%;margin-top:4px;" placeholder="e.g. deepseek/deepseek-v4.1-flash" /></div>' +
			"</div>" +
			"</div>" +
			'<div class="hai-card" style="display:flex;flex-direction:column;gap:10px;">' +
			'<span class="hai-label" style="margin:0;">Access Policy &amp; Safety Limits</span>' +
			'<div class="hai-grid">' +
			'<div><label class="hai-muted" for="hai-set-policy">Who Can Use Inbuilt Chat</label><select id="hai-set-policy" class="hai-select" style="width:100%;margin-top:4px;">' +
			'<option value="admins">Admins only</option>' +
			'<option value="packages">Specific HestiaCP packages (+ optional users)</option>' +
			'<option value="allowlist">Specific users (allowlist)</option>' +
			'<option value="all">All panel users</option>' +
			'<option value="disabled">Disabled (MCP only)</option>' +
			"</select></div>" +
			'<div><label class="hai-muted" for="hai-set-rate">Rate Limit (messages / hour / user)</label><input id="hai-set-rate" type="number" min="1" max="500" class="hai-input" style="width:100%;margin-top:4px;" value="40" /></div>' +
			"</div>" +
			'<div id="hai-set-packages-wrap" style="display:none;">' +
			'<label class="hai-muted">Allowed HestiaCP Packages (users on checked packages get AI chat automatically)</label>' +
			'<div id="hai-set-packages-list" class="hai-pkg-grid"></div>' +
			'<div style="margin-top:8px;"><label class="hai-muted" for="hai-set-packages-extra">Additional Package Names (optional, comma-separated)</label><input id="hai-set-packages-extra" class="hai-input" style="width:100%;margin-top:4px;" placeholder="e.g. pro-plan, agency" /></div>' +
			"</div>" +
			'<div id="hai-set-allowlist-wrap" style="display:none;"><label id="hai-set-allowlist-label" class="hai-muted" for="hai-set-allowlist">Allowed HestiaCP Usernames (comma-separated)</label><input id="hai-set-allowlist" class="hai-input" style="width:100%;margin-top:4px;" placeholder="alice, bob" /></div>' +
			'<div class="hai-grid">' +
			'<div><label class="hai-muted" for="hai-set-usermax">Non-Admin Max Mode</label><select id="hai-set-usermax" class="hai-select" style="width:100%;margin-top:4px;"><option value="readonly">Read-only (readonly)</option><option value="write">Read &amp; edit (write)</option></select></div>' +
			'<div><label class="hai-muted" for="hai-set-userdef">Default Non-Admin Mode</label><select id="hai-set-userdef" class="hai-select" style="width:100%;margin-top:4px;"><option value="readonly">Read-only (readonly)</option><option value="write">Read &amp; edit (write)</option></select></div>' +
			"</div>" +
			'<div><label class="hai-muted" for="hai-set-admindef">Default Admin Mode</label><select id="hai-set-admindef" class="hai-select" style="width:100%;margin-top:4px;"><option value="readonly">Read-only (readonly)</option><option value="write">Read &amp; edit (write)</option><option value="full">Full admin (full)</option></select></div>' +
			"</div>" +
			'<div class="hai-row" style="justify-content:flex-end;">' +
			'<button type="button" id="hai-set-test" class="hai-btn hai-btn-ghost">Test Connection</button>' +
			'<button type="button" id="hai-set-save" class="hai-btn">Save Settings</button>' +
			"</div>" +
			"</div>" +
			"</div>" +
			"</div>";
		document.body.appendChild(backdrop);

		var state = {
			brandName: "HestiaCP AI",
			chatEnabled: false,
			mcpUrl: "",
			lastToken: "",
			user: "",
			role: "user",
			activeTab: "mcp",
			openedOnce: false,
			chat: {
				allowed: false,
				configured: false,
				policy: "admins",
				userPackage: "",
				availablePackages: [],
				model: "",
				allowedModes: ["readonly"],
				mode: "readonly",
				sessions: [],
				currentSessionId: "",
				messages: [],
				pendingApproval: null,
				streaming: false,
				abortCtrl: null
			}
		};

		function setActiveTab(tab) {
			state.activeTab = tab;
			["chat", "mcp", "settings"].forEach(function (name) {
				var btn = document.getElementById("hai-tab-btn-" + name);
				var pane = document.getElementById("hai-pane-" + name);
				if (btn) btn.classList.toggle("is-active", name === tab);
				if (pane) pane.classList.toggle("is-active", name === tab);
			});
		}

		function showMcpError(msg) {
			var box = document.getElementById("hai-mcp-error");
			box.style.display = msg ? "block" : "none";
			box.textContent = msg || "";
		}

		function showChatError(msg) {
			var box = document.getElementById("hai-chat-error");
			box.style.display = msg ? "block" : "none";
			box.textContent = msg || "";
		}

		function refreshSnippet() {
			document.getElementById("hai-mcp-snippet").textContent = buildSnippet(state.mcpUrl, state.lastToken);
		}

		function renderTokens(tokens) {
			var wrap = document.getElementById("hai-mcp-tokens-wrap");
			var active = (tokens || []).filter(function (t) { return t.active; });
			if (active.length === 0) {
				wrap.innerHTML = '<span class="hai-muted">No active tokens yet. Create one above to connect an AI client.</span>';
				return;
			}
			var rows = active.map(function (t) {
				return (
					"<tr>" +
					"<td><code>" + escapeHtml(t.prefix) + "...</code></td>" +
					"<td>" + escapeHtml(t.label || "-") + "</td>" +
					'<td class="hai-nowrap"><code>' + escapeHtml(t.mode) + "</code></td>" +
					'<td class="hai-muted hai-col-date hai-nowrap">' + escapeHtml((t.createdAt || "").slice(0, 10)) + "</td>" +
					'<td style="text-align:right;"><button type="button" class="hai-btn hai-btn-danger" data-revoke-id="' +
					escapeHtml(t.id) + '">Revoke</button></td>' +
					"</tr>"
				);
			}).join("");
			wrap.innerHTML =
				'<div class="hai-table-wrap" style="margin:0;"><table class="hai-table"><thead><tr><th>Prefix</th><th>Label</th><th>Mode</th><th class="hai-col-date">Created</th><th></th></tr></thead><tbody>' +
				rows +
				"</tbody></table></div>";
		}

		function formatModeLabel(mode) {
			if (mode === "write") return "Read & edit";
			if (mode === "full") return "Full admin";
			return "Read-only";
		}

		function updatePolicyFieldVisibility(policy) {
			var showPackages = policy === "packages";
			var showAllowlist = policy === "allowlist" || policy === "packages";
			document.getElementById("hai-set-packages-wrap").style.display = showPackages ? "block" : "none";
			document.getElementById("hai-set-allowlist-wrap").style.display = showAllowlist ? "block" : "none";
			document.getElementById("hai-set-allowlist-label").textContent =
				policy === "packages"
					? "Optional Extra Allowed Usernames (comma-separated)"
					: "Allowed HestiaCP Usernames (comma-separated)";
		}

		function syncUserDefaultModeOptions() {
			var maxSel = document.getElementById("hai-set-usermax");
			var defSel = document.getElementById("hai-set-userdef");
			var writeOpt = defSel.querySelector('option[value="write"]');
			if (writeOpt) writeOpt.disabled = maxSel.value === "readonly";
			if (maxSel.value === "readonly" && defSel.value === "write") {
				defSel.value = "readonly";
			}
		}

		function renderPackageCheckboxes(availablePackages, selectedPackages) {
			var wrap = document.getElementById("hai-set-packages-list");
			var avail = Array.isArray(availablePackages) ? availablePackages : [];
			var selectedSet = {};
			(selectedPackages || []).forEach(function (p) {
				selectedSet[String(p).toLowerCase()] = true;
			});
			var availSet = {};
			avail.forEach(function (p) {
				availSet[String(p).toLowerCase()] = true;
			});

			if (avail.length === 0) {
				wrap.innerHTML = '<span class="hai-muted">No HestiaCP packages detected; enter package names below.</span>';
			} else {
				wrap.innerHTML = avail.map(function (pkg) {
					var checked = selectedSet[pkg.toLowerCase()] ? " checked" : "";
					return (
						'<label class="hai-pkg-opt">' +
						'<input type="checkbox" data-pkg-check="' + escapeHtml(pkg) + '"' + checked + " />" +
						"<span>" + escapeHtml(pkg) + "</span>" +
						"</label>"
					);
				}).join("");
			}

			var extra = (selectedPackages || []).filter(function (p) {
				return !availSet[String(p).toLowerCase()];
			});
			document.getElementById("hai-set-packages-extra").value = extra.join(", ");
		}

		function populateSettingsForm(settings, availablePackages) {
			if (!settings) return;
			if (Array.isArray(availablePackages)) {
				state.chat.availablePackages = availablePackages;
			}
			var llm = settings.llm || {};
			document.getElementById("hai-set-baseurl").value = llm.baseUrl || "";
			document.getElementById("hai-set-apikey").value = "";
			document.getElementById("hai-set-clearkey").checked = false;
			document.getElementById("hai-set-keyhint").textContent = llm.hasApiKey
				? "(Saved: " + (llm.apiKeyHint || "configured") + ")"
				: "(Not set)";
			document.getElementById("hai-set-model").value = llm.model || "";
			document.getElementById("hai-set-fallback").value = llm.fallbackModel || "";
			document.getElementById("hai-set-policy").value = settings.policy || "admins";
			document.getElementById("hai-set-allowlist").value = (settings.allowlist || []).join(", ");
			renderPackageCheckboxes(state.chat.availablePackages, settings.allowedPackages || []);
			updatePolicyFieldVisibility(settings.policy || "admins");
			document.getElementById("hai-set-rate").value = String(settings.rateLimitPerHour || 40);
			document.getElementById("hai-set-usermax").value = settings.userMaxMode || "readonly";
			document.getElementById("hai-set-userdef").value = settings.defaultUserMode || "readonly";
			syncUserDefaultModeOptions();
			document.getElementById("hai-set-admindef").value = settings.defaultAdminMode || "readonly";
		}

		function renderSessionSelect() {
			var sel = document.getElementById("hai-chat-sessions");
			var delBtn = document.getElementById("hai-chat-del");
			var opts = ['<option value="">New conversation</option>'];
			(state.chat.sessions || []).forEach(function (s) {
				var selected = s.id === state.chat.currentSessionId ? " selected" : "";
				opts.push('<option value="' + escapeHtml(s.id) + '"' + selected + ">" + escapeHtml(s.title || "Chat") + "</option>");
			});
			sel.innerHTML = opts.join("");
			delBtn.style.display = state.chat.currentSessionId ? "inline-block" : "none";
		}

		function renderChatMessages() {
			var wrap = document.getElementById("hai-chat-messages");

			if (!state.chat.allowed) {
				var disabledReason = state.chat.policy === "packages" && state.chat.userPackage
					? "Inbuilt AI chat is included on selected hosting packages (your account is on <code>" +
					  escapeHtml(state.chat.userPackage) +
					  "</code>). Contact your administrator to enable it for your package, or connect your own client via MCP."
					: "Inbuilt AI chat is currently disabled for this account.";
				wrap.innerHTML =
					'<div class="hai-card">' +
					'<p style="margin:0 0 8px;">' + disabledReason + "</p>" +
					(state.role === "admin"
						? '<button type="button" class="hai-btn hai-btn-sm" data-goto-tab="settings">Enable in Settings</button>'
						: '<button type="button" class="hai-btn hai-btn-ghost hai-btn-sm" data-goto-tab="mcp">Connect via MCP instead</button>') +
					"</div>";
				return;
			}

			if (!state.chat.configured) {
				wrap.innerHTML =
					'<div class="hai-card">' +
					'<p style="margin:0 0 10px;"><strong>Almost ready:</strong> ' +
					(state.role === "admin"
						? "Add an OpenAI-compatible API key (OpenRouter, OpenAI, Gemini, or local Ollama) in Settings to activate inbuilt chat."
						: "The server administrator has not configured an AI provider yet. You can still connect your own client via the MCP tab.") +
					"</p>" +
					(state.role === "admin"
						? '<button type="button" class="hai-btn hai-btn-sm" data-goto-tab="settings">Open Settings &rarr;</button>'
						: '<button type="button" class="hai-btn hai-btn-ghost hai-btn-sm" data-goto-tab="mcp">Open MCP Tab &rarr;</button>') +
					"</div>";
				return;
			}

			if (state.chat.messages.length === 0) {
				var starters = state.role === "admin"
					? [
						"Check server health, load, and disk usage",
						"List all web domains and SSL status",
						"Show active HestiaCP users and quotas"
					]
					: [
						"List my web domains and SSL certificates",
						"Show my mail domains and accounts",
						"Check my recent backups and disk usage"
					];
				wrap.innerHTML =
					'<div class="hai-card">' +
					'<p style="margin:0;">Ask anything about your HestiaCP account. Every lookup and action runs natively through <strong>hestiacp-mcp</strong> (' +
					escapeHtml(state.chat.mode) + " mode).</p>" +
					'<div class="hai-chips">' +
					starters.map(function (q) {
						return '<button type="button" class="hai-chip" data-starter="' + escapeHtml(q) + '">' + escapeHtml(q) + "</button>";
					}).join("") +
					"</div>" +
					"</div>";
				return;
			}

			var parts = state.chat.messages.map(function (m, msgIdx) {
				if (m.role === "user") {
					return '<div class="hai-msg hai-msg-user">' + escapeHtml(m.content).replace(/\n/g, "<br/>") + "</div>";
				}
				var toolsHtml = "";
				if (Array.isArray(m.toolEvents) && m.toolEvents.length > 0) {
					var runningEv = null;
					var errCount = 0;
					m.toolEvents.forEach(function (ev) {
						if (ev.running) runningEv = ev;
						else if (!ev.ok && !ev.requiresConfirm) errCount += 1;
					});
					var total = m.toolEvents.length;
					var summaryLabel;
					var summaryIcon;
					if (runningEv) {
						summaryIcon = "&#9203;";
						summaryLabel = "Running " + escapeHtml(runningEv.command || runningEv.name || "check") +
							" (" + total + (total === 1 ? " action)" : " actions)");
					} else if (errCount > 0) {
						summaryIcon = "&#9888;";
						summaryLabel = "Ran " + total + (total === 1 ? " action" : " actions") +
							" (" + errCount + " warning" + (errCount === 1 ? "" : "s") + ")";
					} else {
						summaryIcon = "&#10003;";
						summaryLabel = "Ran " + total + (total === 1 ? " action" : " actions");
					}
					var pillsHtml = m.toolEvents.map(function (ev) {
						var cls = ev.running ? "" : ev.ok ? " is-ok" : " is-err";
						var icon = ev.running ? "&#9203;" : ev.ok ? "&#10003;" : "&#9888;";
						var label = ev.command || ev.name || "mcp";
						return '<span class="hai-tool-pill' + cls + '" title="' + escapeHtml(ev.summary || label) + '">' + icon + " " + escapeHtml(label) + "</span>";
					}).join("");
					toolsHtml =
						'<details class="hai-tools-details" data-msg-idx="' + msgIdx + '"' + (m._toolsOpen ? " open" : "") + ">" +
						'<summary class="hai-tools-summary' + (errCount > 0 && !runningEv ? " is-warn" : "") + '">' +
						'<span class="hai-tools-caret">&#9654;</span> ' +
						summaryIcon + " " + summaryLabel +
						"</summary>" +
						'<div class="hai-tools">' + pillsHtml + "</div>" +
						"</details>";
				}
				var bodyHtml = m.content ? renderMarkdown(m.content) : (m.streaming ? '<span class="hai-muted">Thinking...</span>' : "");
				return '<div class="hai-msg hai-msg-assistant">' + toolsHtml + bodyHtml + "</div>";
			});

			if (state.chat.pendingApproval) {
				var ap = state.chat.pendingApproval;
				parts.push(
					'<div class="hai-confirm" id="hai-confirm-card">' +
					'<div class="hai-confirm-head">' +
					"<span>Confirmation Required (" + escapeHtml(String(ap.risk || "destructive").toUpperCase()) + ")</span>" +
					"<code>" + escapeHtml(ap.command || ap.toolName) + "</code>" +
					"</div>" +
					'<div class="hai-muted">Review the exact command before approving execution:</div>' +
					'<pre class="hai-code">' + escapeHtml(ap.preview || "") + "</pre>" +
					'<div class="hai-row" style="justify-content:flex-end;">' +
					'<button type="button" class="hai-btn hai-btn-ghost hai-btn-sm" id="hai-approve-cancel">Cancel</button>' +
					'<button type="button" class="hai-btn hai-btn-danger-solid hai-btn-sm" id="hai-approve-run">Approve &amp; Run</button>' +
					"</div>" +
					"</div>"
				);
			}

			wrap.innerHTML = parts.join("");
			wrap.scrollTop = wrap.scrollHeight;
		}

		function updateComposerControls() {
			var sendBtn = document.getElementById("hai-chat-send");
			var stopBtn = document.getElementById("hai-chat-stop");
			var input = document.getElementById("hai-chat-input");
			var foot = document.getElementById("hai-chat-foot");
			var canSend = state.chat.allowed && state.chat.configured && !state.chat.streaming && !state.chat.pendingApproval;
			sendBtn.disabled = !canSend;
			sendBtn.style.display = state.chat.streaming ? "none" : "inline-block";
			stopBtn.style.display = state.chat.streaming ? "inline-block" : "none";
			input.disabled = !canSend;
			foot.textContent = state.chat.configured
				? (state.chat.model || "LLM") + " · " + state.chat.mode + " · via hestiacp-mcp"
				: "Powered by hestiacp-mcp";
		}

		function loadSessionsList() {
			if (!state.chatEnabled || !state.chat.allowed) return Promise.resolve();
			return fetch(CHAT_API + "?action=sessions", { credentials: "same-origin" })
				.then(parseJsonResponse)
				.then(function (data) {
					if (data.ok && Array.isArray(data.sessions)) {
						state.chat.sessions = data.sessions;
						renderSessionSelect();
					}
				})
				.catch(function () {});
		}

		function loadChatStatus() {
			if (!state.chatEnabled) return Promise.resolve();
			showChatError("");
			return fetch(CHAT_API + "?action=status", { credentials: "same-origin" })
				.then(parseJsonResponse)
				.then(function (data) {
					if (!data.ok) {
						showChatError(data.error || "Failed to load chat status.");
						return;
					}
					state.chat.allowed = Boolean(data.allowed);
					state.chat.configured = Boolean(data.configured);
					state.chat.policy = data.policy || "admins";
					state.chat.userPackage = data.userPackage || "";
					state.chat.model = data.model || "";
					state.chat.allowedModes = data.allowedModes || ["readonly"];
					if (state.chat.allowedModes.indexOf(state.chat.mode) < 0) {
						state.chat.mode = data.defaultMode || state.chat.allowedModes[0] || "readonly";
					}

					var modeSel = document.getElementById("hai-chat-mode");
					modeSel.innerHTML = state.chat.allowedModes.map(function (m) {
						var sel = m === state.chat.mode ? " selected" : "";
						return '<option value="' + escapeHtml(m) + '"' + sel + ">" + escapeHtml(formatModeLabel(m)) + "</option>";
					}).join("");
					modeSel.disabled = state.chat.allowedModes.length <= 1;

					var showChat = data.allowed || data.role === "admin";
					document.getElementById("hai-tab-btn-chat").style.display = showChat ? "inline-block" : "none";
					document.getElementById("hai-tab-btn-settings").style.display = data.role === "admin" ? "inline-block" : "none";

					if (!state.openedOnce) {
						state.openedOnce = true;
						setActiveTab(showChat ? "chat" : "mcp");
					} else if (!showChat && state.activeTab === "chat") {
						setActiveTab("mcp");
					}

					if (data.settings) populateSettingsForm(data.settings, data.availablePackages);
					renderSessionSelect();
					renderChatMessages();
					updateComposerControls();
					return loadSessionsList();
				})
				.catch(function (err) {
					showChatError("Failed to load chat status: " + err);
				});
		}

		function loadMcpState() {
			showMcpError("");
			return fetch(TOKENS_API, { credentials: "same-origin" })
				.then(parseJsonResponse)
				.then(function (data) {
					if (!data.ok) {
						showMcpError(data.error || "Failed to load MCP settings.");
						return;
					}
					state.mcpUrl = data.mcpUrl;
					state.user = data.user;
					state.role = data.role;
					state.brandName = data.brandName || "HestiaCP AI";
					state.chatEnabled = Boolean(data.chatEnabled);

					document.getElementById("hai-brand").textContent = state.chatEnabled
						? state.brandName
						: state.brandName + " (MCP)";
					document.getElementById("hai-scope-badge").textContent = data.user + " (" + data.role + ")";
					document.getElementById("hai-mcp-url").value = data.mcpUrl;
					if (data.docsUrl) {
						document.getElementById("hai-mcp-docs").href = data.docsUrl;
					}

					backdrop.classList.toggle("is-drawer", state.chatEnabled);
					document.getElementById("hai-tabs").classList.toggle("is-visible", state.chatEnabled);
					var iconEl = document.getElementById("hestia-ai-trigger-icon");
					if (iconEl) {
						iconEl.className = state.chatEnabled ? "fas fa-comments" : "fas fa-plug";
					}
					if (!state.chatEnabled) {
						setActiveTab("mcp");
					}

					var sel = document.getElementById("hai-mcp-mode-in");
					var prevMcpMode = sel.value;
					sel.innerHTML = (data.allowedModes || ["readonly"]).map(function (m) {
						return '<option value="' + escapeHtml(m) + '">' + escapeHtml(formatModeLabel(m)) + "</option>";
					}).join("");
					if (prevMcpMode && (data.allowedModes || []).indexOf(prevMcpMode) >= 0) {
						sel.value = prevMcpMode;
					}
					fab.title = state.chatEnabled ? state.brandName : state.brandName + " (MCP)";
					fab.setAttribute("aria-label", "Open " + fab.title);
					refreshSnippet();
					renderTokens(data.tokens);

					if (state.chatEnabled) {
						return loadChatStatus();
					}
				})
				.catch(function (err) {
					showMcpError("Network error loading AI/MCP settings: " + err);
				});
		}

		function streamSseRequest(url, payload, assistantMsg) {
			state.chat.streaming = true;
			state.chat.pendingApproval = null;
			state.chat.abortCtrl = new AbortController();
			showChatError("");
			updateComposerControls();
			renderChatMessages();

			return fetch(url, {
				method: "POST",
				credentials: "same-origin",
				headers: {
					"Content-Type": "application/json",
					"X-CSRF-Token": getCsrfToken()
				},
				body: JSON.stringify(payload),
				signal: state.chat.abortCtrl.signal
			}).then(function (res) {
				var ct = (res.headers.get("content-type") || "").toLowerCase();
				if (!res.ok || ct.indexOf("text/event-stream") < 0) {
					return parseJsonResponse(res).then(function (data) {
						throw new Error((data && data.error) || "Request failed (HTTP " + res.status + ").");
					});
				}
				var reader = res.body.getReader();
				var decoder = new TextDecoder();
				var buf = "";

				function handleEvent(evName, evData) {
					if (evName === "session" && evData && evData.sessionId) {
						state.chat.currentSessionId = evData.sessionId;
					} else if (evName === "step_reset") {
						assistantMsg.content = "";
						renderChatMessages();
					} else if (evName === "delta" && evData && typeof evData.content === "string") {
						assistantMsg.content += evData.content;
						renderChatMessages();
					} else if (evName === "tool_start" && evData) {
						assistantMsg.toolEvents.push({
							id: evData.id,
							name: evData.name,
							command: evData.command || (evData.action ? evData.name + "." + evData.action : evData.name),
							running: true,
							ok: false,
							summary: "Running..."
						});
						renderChatMessages();
					} else if (evName === "tool_end" && evData) {
						var found = assistantMsg.toolEvents.find(function (t) { return t.id === evData.id; });
						if (found) {
							found.running = false;
							found.ok = Boolean(evData.ok);
							found.command = evData.command || found.command;
							found.summary = evData.summary || "";
						} else {
							assistantMsg.toolEvents.push({
								id: evData.id,
								name: evData.name,
								command: evData.command || evData.name,
								running: false,
								ok: Boolean(evData.ok),
								summary: evData.summary || ""
							});
						}
						renderChatMessages();
					} else if (evName === "confirm_required" && evData) {
						state.chat.pendingApproval = evData;
						renderChatMessages();
					} else if (evName === "error" && evData) {
						showChatError(evData.message || "Chat error.");
					}
				}

				function pump() {
					return reader.read().then(function (step) {
						if (step.done) return;
						buf += decoder.decode(step.value, { stream: true });
						var parts = buf.split("\n\n");
						buf = parts.pop() || "";
						parts.forEach(function (block) {
							var lines = block.split("\n");
							var evName = "message";
							var dataStr = "";
							lines.forEach(function (ln) {
								if (ln.indexOf("event:") === 0) evName = ln.slice(6).trim();
								else if (ln.indexOf("data:") === 0) dataStr += ln.slice(5).trim();
							});
							if (dataStr) {
								try {
									handleEvent(evName, JSON.parse(dataStr));
								} catch (_e) {}
							}
						});
						return pump();
					});
				}
				return pump();
			}).catch(function (err) {
				if (err && err.name === "AbortError") {
					assistantMsg.content += assistantMsg.content ? "\n\n_(Stopped)_" : "_(Stopped)_";
				} else {
					showChatError(err ? err.message : "Chat request failed.");
				}
			}).finally(function () {
				assistantMsg.streaming = false;
				state.chat.streaming = false;
				state.chat.abortCtrl = null;
				renderChatMessages();
				updateComposerControls();
				loadSessionsList();
			});
		}

		function sendChatMessage(text) {
			var msg = String(text || "").trim();
			if (!msg || state.chat.streaming || !state.chat.allowed || !state.chat.configured) return;
			state.chat.messages.push({ role: "user", content: msg });
			var assistantMsg = { role: "assistant", content: "", toolEvents: [], streaming: true };
			state.chat.messages.push(assistantMsg);
			var payload = { message: msg, mode: state.chat.mode };
			if (state.chat.currentSessionId) payload.sessionId = state.chat.currentSessionId;
			streamSseRequest(CHAT_API + "?action=chat", payload, assistantMsg);
		}

		function respondApproval(approve) {
			var ap = state.chat.pendingApproval;
			if (!ap || state.chat.streaming) return;
			var lastMsg = state.chat.messages[state.chat.messages.length - 1];
			var assistantMsg = (lastMsg && lastMsg.role === "assistant")
				? lastMsg
				: { role: "assistant", content: "", toolEvents: [], streaming: true };
			if (assistantMsg !== lastMsg) state.chat.messages.push(assistantMsg);
			assistantMsg.streaming = true;
			streamSseRequest(
				CHAT_API + "?action=approve",
				{
					approvalId: ap.approvalId,
					sessionId: ap.sessionId,
					mode: ap.mode || state.chat.mode,
					approve: Boolean(approve)
				},
				assistantMsg
			);
		}

		function openModal(e) {
			if (e && e.preventDefault) e.preventDefault();
			state.lastToken = "";
			state.lastSetupPrompt = "";
			document.getElementById("hai-mcp-fresh").style.display = "none";
			fab.classList.add("is-hidden");
			backdrop.classList.add("is-open");
			loadMcpState();
		}

		function closeModal() {
			if (state.chat.abortCtrl) state.chat.abortCtrl.abort();
			backdrop.classList.remove("is-open");
			fab.classList.remove("is-hidden");
		}

		document.getElementById("hestia-ai-trigger").addEventListener("click", openModal);
		backdrop.querySelector(".hai-close").addEventListener("click", closeModal);
		backdrop.addEventListener("click", function (e) {
			if (e.target === backdrop) closeModal();
		});
		document.addEventListener("keydown", function (e) {
			if (e.key === "Escape" && backdrop.classList.contains("is-open")) closeModal();
		});

		document.getElementById("hai-tabs").addEventListener("click", function (e) {
			var btn = e.target.closest("[data-tab]");
			if (btn) setActiveTab(btn.getAttribute("data-tab"));
		});

		document.getElementById("hai-mcp-copy-url").addEventListener("click", function () {
			copyText(state.mcpUrl, this);
		});
		document.getElementById("hai-mcp-copy-snippet").addEventListener("click", function () {
			copyText(document.getElementById("hai-mcp-snippet").textContent, this);
		});

		document.getElementById("hai-mcp-create-btn").addEventListener("click", function () {
			showMcpError("");
			var btn = this;
			var origLabel = btn.textContent;
			btn.disabled = true;
			btn.textContent = "Generating...";
			var modeVal = document.getElementById("hai-mcp-mode-in").value || "readonly";
			var labelVal = (document.getElementById("hai-mcp-label-in").value || "").trim() || ("MCP client (" + modeVal + ")");
			var body = new URLSearchParams();
			body.set("token", getCsrfToken());
			body.set("action", "create");
			body.set("mode", modeVal);
			body.set("label", labelVal);

			fetch(TOKENS_API, {
				method: "POST",
				credentials: "same-origin",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: body.toString()
			})
				.then(parseJsonResponse)
				.then(function (data) {
					btn.disabled = false;
					btn.textContent = origLabel;
					if (!data.ok) {
						showMcpError(data.error || "Failed to create token.");
						return;
					}
					state.lastToken = data.token || "";
					state.lastSetupPrompt = buildSetupPrompt(data.mcpUrl || state.mcpUrl, state.lastToken, state.user, modeVal);
					document.getElementById("hai-mcp-label-in").value = "";
					refreshSnippet();

					var fresh = document.getElementById("hai-mcp-fresh");
					fresh.innerHTML =
						'<div class="hai-row" style="justify-content:space-between;align-items:center;">' +
						'<strong id="hai-mcp-copy-status">Token generated — copying setup prompt...</strong>' +
						'<button type="button" id="hai-mcp-copy-prompt" class="hai-btn hai-btn-ghost hai-btn-sm">Copy Prompt</button>' +
						"</div>" +
						'<div class="hai-muted" style="margin-top:6px;">Only its SHA-256 hash is stored on the server. Revoke anytime below.</div>';
					fresh.style.display = "block";
					var copyPromptBtn = document.getElementById("hai-mcp-copy-prompt");
					if (copyPromptBtn) {
						copyPromptBtn.addEventListener("click", function () {
							copyText(state.lastSetupPrompt, copyPromptBtn);
						});
					}
					copyToClipboard(state.lastSetupPrompt).then(function (copied) {
						var statusEl = document.getElementById("hai-mcp-copy-status");
						if (!statusEl) return;
						statusEl.textContent = copied
							? "\u2713 Token generated & setup prompt copied — paste directly into Claude, Cursor, or ChatGPT."
							: "Token generated (shown once) — click Copy Prompt to copy.";
					});
					loadMcpState();
				})
				.catch(function (err) {
					btn.disabled = false;
					btn.textContent = origLabel;
					showMcpError("Failed to create token: " + err);
				});
		});

		document.getElementById("hai-mcp-tokens-wrap").addEventListener("click", function (e) {
			var btn = e.target.closest("[data-revoke-id]");
			if (!btn) return;
			var tid = btn.getAttribute("data-revoke-id");
			btn.disabled = true;
			var body = new URLSearchParams();
			body.set("token", getCsrfToken());
			body.set("action", "revoke");
			body.set("token_id", tid);

			fetch(TOKENS_API, {
				method: "POST",
				credentials: "same-origin",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: body.toString()
			})
				.then(parseJsonResponse)
				.then(function (data) {
					if (!data.ok) {
						showMcpError(data.error || "Failed to revoke token.");
						btn.disabled = false;
						return;
					}
					loadMcpState();
				})
				.catch(function (err) {
					showMcpError("Failed to revoke token: " + err);
					btn.disabled = false;
				});
		});

		document.getElementById("hai-chat-mode").addEventListener("change", function () {
			state.chat.mode = this.value;
			updateComposerControls();
			if (state.chat.messages.length === 0) renderChatMessages();
		});

		document.getElementById("hai-chat-new").addEventListener("click", function () {
			state.chat.currentSessionId = "";
			state.chat.messages = [];
			state.chat.pendingApproval = null;
			showChatError("");
			renderSessionSelect();
			renderChatMessages();
			updateComposerControls();
		});

		document.getElementById("hai-chat-sessions").addEventListener("change", function () {
			var sid = this.value;
			state.chat.pendingApproval = null;
			showChatError("");
			if (!sid) {
				state.chat.currentSessionId = "";
				state.chat.messages = [];
				renderSessionSelect();
				renderChatMessages();
				updateComposerControls();
				return;
			}
			fetch(CHAT_API + "?action=session&id=" + encodeURIComponent(sid), { credentials: "same-origin" })
				.then(parseJsonResponse)
				.then(function (data) {
					if (!data.ok || !data.session) {
						showChatError(data.error || "Failed to load thread.");
						return;
					}
					state.chat.currentSessionId = data.session.id;
					state.chat.messages = data.session.messages || [];
					renderSessionSelect();
					renderChatMessages();
					updateComposerControls();
				})
				.catch(function (err) {
					showChatError("Failed to load thread: " + err);
				});
		});

		document.getElementById("hai-chat-del").addEventListener("click", function () {
			var sid = state.chat.currentSessionId;
			if (!sid) return;
			fetch(CHAT_API + "?action=delete_session", {
				method: "POST",
				credentials: "same-origin",
				headers: { "Content-Type": "application/json", "X-CSRF-Token": getCsrfToken() },
				body: JSON.stringify({ sessionId: sid })
			})
				.then(parseJsonResponse)
				.then(function () {
					state.chat.currentSessionId = "";
					state.chat.messages = [];
					state.chat.pendingApproval = null;
					loadSessionsList();
					renderSessionSelect();
					renderChatMessages();
					updateComposerControls();
				});
		});

		document.getElementById("hai-chat-messages").addEventListener("toggle", function (e) {
			var det = e.target;
			if (!det || !det.matches || !det.matches("details.hai-tools-details")) return;
			var idx = Number(det.getAttribute("data-msg-idx"));
			if (Number.isInteger(idx) && state.chat.messages[idx]) {
				state.chat.messages[idx]._toolsOpen = Boolean(det.open);
			}
		}, true);

		document.getElementById("hai-chat-messages").addEventListener("click", function (e) {
			var gotoBtn = e.target.closest("[data-goto-tab]");
			if (gotoBtn) {
				setActiveTab(gotoBtn.getAttribute("data-goto-tab"));
				return;
			}
			var starterBtn = e.target.closest("[data-starter]");
			if (starterBtn) {
				sendChatMessage(starterBtn.getAttribute("data-starter"));
				return;
			}
			if (e.target.closest("#hai-approve-run")) {
				respondApproval(true);
				return;
			}
			if (e.target.closest("#hai-approve-cancel")) {
				respondApproval(false);
			}
		});

		var chatInput = document.getElementById("hai-chat-input");
		document.getElementById("hai-chat-send").addEventListener("click", function () {
			var val = chatInput.value;
			chatInput.value = "";
			sendChatMessage(val);
		});
		document.getElementById("hai-chat-stop").addEventListener("click", function () {
			if (state.chat.abortCtrl) state.chat.abortCtrl.abort();
		});
		chatInput.addEventListener("keydown", function (e) {
			if (e.key === "Enter" && !e.shiftKey) {
				e.preventDefault();
				var val = chatInput.value;
				chatInput.value = "";
				sendChatMessage(val);
			}
		});

		document.getElementById("hai-set-policy").addEventListener("change", function () {
			updatePolicyFieldVisibility(this.value);
		});
		document.getElementById("hai-set-usermax").addEventListener("change", syncUserDefaultModeOptions);

		document.getElementById("hai-pane-settings").addEventListener("click", function (e) {
			var pBtn = e.target.closest("[data-preset]");
			if (!pBtn) return;
			var preset = LLM_PRESETS[pBtn.getAttribute("data-preset")];
			if (!preset) return;
			document.getElementById("hai-set-baseurl").value = preset.baseUrl;
			document.getElementById("hai-set-model").value = preset.model;
		});

		function collectSettingsPayload() {
			var selectedPkgs = [];
			document.querySelectorAll("#hai-set-packages-list input[data-pkg-check]:checked").forEach(function (cb) {
				selectedPkgs.push(cb.getAttribute("data-pkg-check"));
			});
			var extraPkgs = document.getElementById("hai-set-packages-extra").value.split(/[\s,]+/);
			extraPkgs.forEach(function (p) {
				var clean = p.trim();
				if (clean) selectedPkgs.push(clean);
			});
			return {
				policy: document.getElementById("hai-set-policy").value,
				allowedPackages: selectedPkgs,
				allowlist: document.getElementById("hai-set-allowlist").value,
				userMaxMode: document.getElementById("hai-set-usermax").value,
				defaultUserMode: document.getElementById("hai-set-userdef").value,
				defaultAdminMode: document.getElementById("hai-set-admindef").value,
				rateLimitPerHour: Number(document.getElementById("hai-set-rate").value) || 40,
				llm: {
					baseUrl: document.getElementById("hai-set-baseurl").value.trim(),
					apiKey: document.getElementById("hai-set-apikey").value.trim(),
					clearApiKey: document.getElementById("hai-set-clearkey").checked,
					model: document.getElementById("hai-set-model").value.trim(),
					fallbackModel: document.getElementById("hai-set-fallback").value.trim()
				}
			};
		}

		function showSettingsFeedback(okMsg, errMsg) {
			var okBox = document.getElementById("hai-set-msg");
			var errBox = document.getElementById("hai-set-err");
			okBox.style.display = okMsg ? "block" : "none";
			okBox.textContent = okMsg || "";
			errBox.style.display = errMsg ? "block" : "none";
			errBox.textContent = errMsg || "";
		}

		document.getElementById("hai-set-test").addEventListener("click", function () {
			var btn = this;
			btn.disabled = true;
			showSettingsFeedback("", "");
			var payload = collectSettingsPayload();
			fetch(CHAT_API + "?action=test_llm", {
				method: "POST",
				credentials: "same-origin",
				headers: { "Content-Type": "application/json", "X-CSRF-Token": getCsrfToken() },
				body: JSON.stringify({ llm: payload.llm })
			})
				.then(parseJsonResponse)
				.then(function (data) {
					btn.disabled = false;
					if (data.ok) {
						showSettingsFeedback(
							"Connection OK (" + (data.model || "model") + ", " + (data.latencyMs || 0) + "ms): " + (data.reply || "OK"),
							""
						);
					} else {
						showSettingsFeedback("", data.error || "Connection test failed.");
					}
				})
				.catch(function (err) {
					btn.disabled = false;
					showSettingsFeedback("", "Connection test error: " + err);
				});
		});

		document.getElementById("hai-set-save").addEventListener("click", function () {
			var btn = this;
			btn.disabled = true;
			showSettingsFeedback("", "");
			var payload = collectSettingsPayload();
			fetch(CHAT_API + "?action=save_settings", {
				method: "POST",
				credentials: "same-origin",
				headers: { "Content-Type": "application/json", "X-CSRF-Token": getCsrfToken() },
				body: JSON.stringify(payload)
			})
				.then(parseJsonResponse)
				.then(function (data) {
					btn.disabled = false;
					if (!data.ok) {
						showSettingsFeedback("", data.error || "Failed to save settings.");
						return;
					}
					if (data.settings) populateSettingsForm(data.settings, data.availablePackages);
					showSettingsFeedback("Settings saved and applied live (no restart needed).", "");
					loadChatStatus();
				})
				.catch(function (err) {
					btn.disabled = false;
					showSettingsFeedback("", "Error saving settings: " + err);
				});
		});
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", init);
	} else {
		init();
	}
})();
