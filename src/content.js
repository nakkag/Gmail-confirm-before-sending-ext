(function() {
	let sendInterval = null;

	const DELAY_DEFAULT = 3;
	const DOMAIN_PATTERN = "(?:[a-zA-Z0-9][a-zA-Z0-9-]*\\.)+(?:[a-zA-Z]{2,}|[xX][nN]--[a-zA-Z0-9-]+)";
	const DOMAIN_REGEXP = new RegExp(`^${DOMAIN_PATTERN}$`);
	// アドレスの直後は区切り文字か終端に限る
	const MAIL_PATTERN = `[a-zA-Z0-9_.+-]+@(${DOMAIN_PATTERN})(?![^\\s<>,;:"'()\\[\\]])`;
	const MAIL_REGEXP = new RegExp(MAIL_PATTERN);
	// 双方向テキストの埋め込み・上書き・分離の制御文字
	const BIDI_CONTROL_REGEXP = /[‪-‮⁦-⁩]/g;
	const FROM_SELECTOR = "form[method='POST'] div[role='button'][aria-haspopup='true'][aria-expanded='false']";
	const SUBJECT_SELECTOR = "input[name='subjectbox']";
	const HOOK_CHECK_DELAY = 2000;

	let disableAutocompleteType = 0;
	let ownDomains = [];
	chrome.storage.sync.get({
		disableAutocompleteType: 1,
		ownDomains: []
	}, function(items) {
		disableAutocompleteType = [0, 1, 2].includes(items.disableAutocompleteType) ? items.disableAutocompleteType : 1;
		if (Array.isArray(items.ownDomains)) {
			ownDomains = items.ownDomains.filter(d => typeof d === "string" && DOMAIN_REGEXP.test(d)).map(d => d.toLowerCase());
		}
	});

	document.addEventListener("keydown", event => {
		const modal = document.querySelector(".gsc-modal");
		if (sendInterval || (event.key === "Escape" && modal)) {
			event.stopPropagation();
			document.getElementById("gsc-cancel-send").click();
			return;
		}
		if (modal) {
			// ダイアログ表示中のキー入力はGmailに渡さない
			event.stopPropagation();
			if (event.key === "Tab") {
				trapFocus(event, modal);
			} else if (event.key === "Enter") {
				if (document.activeElement && document.activeElement.tagName && document.activeElement.tagName.toLowerCase() !== "button") {
					document.getElementById("gsc-confirm-send").click();
				}
			}
			return;
		}
		if (event.key === "Enter") {
			if (event.ctrlKey || event.metaKey) {
				const composeWindow = getComposeWindow(event.target);
				if (composeWindow) {
					event.stopPropagation();
					const button = composeWindow.querySelector(".gsc-confirm-send-button");
					if (button) {
						button.click();
					}
					return;
				}
			}
			if (!checkAutocomplete()) {
				// Enterキーでの補完を抑制
				event.stopPropagation();
				return;
			}
		}
		if (disableAutocompleteType !== 0 && event.key === "Tab") {
			if (closestCompose(event.target) && !checkAutocomplete()) {
				// Tabキーでの補完を抑制
				event.stopPropagation();
				return;
			}
		}
	}, true);

	// ダイアログ表示中はフォーカスをダイアログ内に留める
	let focusing = false;
	document.addEventListener("focusin", event => {
		const modal = document.querySelector(".gsc-modal");
		if (!modal || focusing || modal.contains(event.target)) {
			return;
		}
		focusing = true;
		modal.focus();
		focusing = false;
	}, true);

	const observer = new MutationObserver(() => {
		document.querySelectorAll("div.J-J5-Ji.btA div[role='button'][jslog]").forEach(s => setSendButton(s));
		document.querySelectorAll("div[peoplekit-id='noeiCf']").forEach(l => disableAutocomplete(l));
		scheduleHookCheck();
	});
	observer.observe(document.body, { childList: true, subtree: true });

	// 要素の作成
	function createElement(tag, attrs, ...children) {
		const elm = document.createElement(tag);
		Object.entries(attrs || {}).forEach(([name, value]) => elm.setAttribute(name, value));
		elm.append(...children);
		return elm;
	}

	// 表示用の文字列
	function visibleText(str) {
		return str.replace(BIDI_CONTROL_REGEXP, "�");
	}

	// 文字列に含まれるアドレスのドメイン一覧
	function findDomains(str) {
		return [...str.matchAll(new RegExp(MAIL_PATTERN, "g"))].map(m => m[1].toLowerCase());
	}

	// ドメイン取得
	function getDomain(m) {
		// 引用符で囲まれた表示名は対象外
		const domains = new Set(findDomains(m.replace(/"(?:[^"\\]|\\.)*"/g, " ")));
		// ドメインを1つに特定できない場合は不明とする
		return (domains.size === 1) ? [...domains][0] : "";
	}

	// 自ドメインの一覧
	function getOwnDomains(composeWindow) {
		if (ownDomains.length > 0) {
			return ownDomains;
		}
		let domain = "";
		const from = composeWindow ? composeWindow.querySelector("input[name='from']") : null;
		if (from && from.value) {
			domain = getDomain(from.value);
		} else {
			const d = findDomains(document.title);
			if (d.length > 0) {
				domain = d.at(-1);
			}
		}
		return (domain) ? [domain] : [];
	}

	// 自ドメインの判定
	function isOwnDomain(domains, domain) {
		return domain !== "" && domains.includes(domain);
	}

	// ダイアログまたはリージョンの取得
	function closestCompose(elm) {
		if (!elm || !elm.closest) {
			return null;
		}
		return elm.closest("div[role='dialog']") || elm.closest("div[role='region']");
	}

	// 作成ウィンドウの取得
	function getComposeWindow(elm) {
		const w = closestCompose(elm);
		if (w || !elm || !elm.parentElement) {
			return w;
		}
		// 件名を含む親のうち、置き換えた送信ボタンを含むものを優先
		let ret = null;
		for (let p = elm.parentElement; p; p = p.parentElement) {
			if (!p.querySelector(SUBJECT_SELECTOR)) {
				continue;
			}
			if (p.querySelector(".gsc-confirm-send-button")) {
				return p;
			}
			if (!ret) {
				ret = p;
			}
		}
		return ret;
	}

	// ダイアログ内のフォーカス移動
	function trapFocus(event, modal) {
		const items = [...modal.querySelectorAll("input, button:not([disabled])")];
		if (items.length === 0) {
			event.preventDefault();
			return;
		}
		const first = items[0];
		const last = items.at(-1);
		const active = document.activeElement;
		if (event.shiftKey) {
			if (active === first || active === modal || !modal.contains(active)) {
				event.preventDefault();
				last.focus();
			}
		} else if (active === last || !modal.contains(active)) {
			event.preventDefault();
			first.focus();
		}
	}

	// 送信ボタンを置き換えできていない作成ウィンドウのチェック
	const composeFound = new WeakSet();
	const composeIgnored = new WeakSet();
	let hookCheckTimer = null;
	function scheduleHookCheck() {
		if (!hookCheckTimer) {
			hookCheckTimer = setTimeout(checkHook, HOOK_CHECK_DELAY);
		}
	}
	function isHooked(subject) {
		let w = closestCompose(subject);
		if (!w) {
			w = getComposeWindow(subject);
			return !!w && !!w.querySelector(".gsc-confirm-send-button");
		}
		for (; w; w = closestCompose(w.parentElement)) {
			if (w.querySelector(".gsc-confirm-send-button")) {
				return true;
			}
		}
		return false;
	}
	function checkHook() {
		hookCheckTimer = null;
		const failed = [];
		let pending = false;
		document.querySelectorAll(SUBJECT_SELECTOR).forEach(subject => {
			if (composeIgnored.has(subject) || isHooked(subject)) {
				return;
			}
			if (composeFound.has(subject)) {
				failed.push(subject);
			} else {
				// 初回は保留し、次回のチェックで判定
				composeFound.add(subject);
				pending = true;
			}
		});
		const warning = document.querySelector(".gsc-warning");
		if (failed.length === 0) {
			if (warning) {
				warning.remove();
			}
		} else if (!warning) {
			const close = createElement("button", {type: "button"}, "×");
			close.addEventListener("click", () => {
				document.querySelectorAll(SUBJECT_SELECTOR).forEach(subject => composeIgnored.add(subject));
				close.parentNode.remove();
			});
			document.body.appendChild(createElement("div", {class: "gsc-warning", role: "alert"},
				createElement("span", null, chrome.i18n.getMessage("warn_hook_failed")), close));
		}
		if (pending) {
			scheduleHookCheck();
		}
	}

	// オートコンプリートのチェック
	function checkAutocomplete() {
		if (disableAutocompleteType === 0) {
			return true;
		}
		let ret = false;
		if (disableAutocompleteType === 1) {
			// リストで選択がある場合はオートコンプリートを有効とする
			ret = [...document.querySelectorAll("div[peoplekit-id='noeiCf']")].find(list => {
				return (list.style.display !== "none" && list.querySelector("div[role='option'].bjE"));
			});
		}
		if (!ret && document.activeElement && document.activeElement.value &&
			MAIL_REGEXP.test(document.activeElement.value)) {
			// メールアドレスが入力済の場合はリンクにするため有効とする
			ret = true;
		}
		return ret;
	}

	// オートコンプリートの無効化
	let dispObserver = null;
	function disableAutocomplete(list) {
		if (list.style.display === "none" || disableAutocompleteType === 0) {
			return;
		}
		if (disableAutocompleteType === 2) {
			// オートコンプリート無効
			list.remove();
			return;
		}

		// 別ドメインのみオートコンプリート無効
		const composeWindow = [document.activeElement, list].map(e => getComposeWindow(e)).find(w => w && w.querySelector("input[name='from']"));
		const domains = getOwnDomains(composeWindow);
		list.querySelectorAll("div[role='option']").forEach(op => {
			const d = op.querySelector("div[data-hovercard-id]");
			let own = false;
			if (d && d.dataset.hovercardId) {
				own = isOwnDomain(domains, getDomain(d.dataset.hovercardId));
			} else if (!op.textContent.trim()) {
				// 内容が未設定の候補は判定しない
				return;
			} else {
				const found = findDomains(op.textContent);
				own = found.length > 0 && found.every(f => isOwnDomain(domains, f));
			}
			if (!own) {
				op.remove();
			}
		});
		if (dispObserver) {
			dispObserver.disconnect();
			dispObserver = null;
		}
		if (list.querySelectorAll("div[role='option']").length === 0) {
			// 空のメニューは非表示にする
			list.style.display = "none";
			dispObserver = new MutationObserver(mr => {
				mr.forEach(({target, oldValue}) => {
					if (/display *: *none/.test(oldValue) && target.style.display !== "none") {
						// 空のメニューが再表示されたら非表示にする
						target.style.display = "none";
					}
				});
			});
			dispObserver.observe(list, {attributes: true, attributeFilter: ['style'], attributeOldValue: true});
		}
	}

	// 送信ボタンの置き換え
	function setSendButton(sendButton) {
		if (sendButton.dataset.gscAdded) {
			// 設定済
			return;
		}
		// アドレス等を取得するための親を取得
		const dialog = getComposeWindow(sendButton);
		if (!dialog) {
			return;
		}
		sendButton.dataset.gscAdded = "true";
		const otherSendButton = sendButton.nextElementSibling;
		// 送信ボタンの置き換え
		const display = sendButton.style.display;
		sendButton.classList.add("gsc-confirm");
		const newSendButton = sendButton.cloneNode(true);
		sendButton.style.display = "none";
		newSendButton.setAttribute("id", "");
		newSendButton.classList.add("gsc-confirm-send-button");
		sendButton.parentNode.appendChild(newSendButton);
		newSendButton.addEventListener("click", e => {
			chrome.storage.sync.get({
				delay: DELAY_DEFAULT
			}, function(items) {
				let delay = items.delay;
				if (!Number.isInteger(delay) || delay < 0 || delay > 999) {
					delay = DELAY_DEFAULT;
				}
				showDialog(dialog, delay, sendButton.textContent, () => {
					sendButton.dispatchEvent(new MouseEvent("click"));
				});
			});
		});
		// その他の送信オプションの置き換え
		if (otherSendButton) {
			otherSendButton.classList.add("gsc-confirm");
			const newOtherSendButton = otherSendButton.cloneNode(true);
			otherSendButton.style.display = "none";
			newOtherSendButton.setAttribute("id", "");
			otherSendButton.parentNode.appendChild(newOtherSendButton);
			const guardEvents = ["mousedown", "mouseup", "click", "keydown"];
			// 元の送信ボタンを再度隠す
			const hideOriginal = () => {
				guardEvents.forEach(type => document.removeEventListener(type, guardOriginal, true));
				sendButton.style.display = "none";
				otherSendButton.style.display = "none";
				newSendButton.style.display = display;
				newOtherSendButton.style.display = display;
			};
			// 元の送信ボタンの直接操作は無効にする
			const guardOriginal = e => {
				if (sendButton.contains(e.target)) {
					e.stopPropagation();
					e.preventDefault();
					hideOriginal();
				} else if (e.type === "click") {
					setTimeout(hideOriginal, 0);
				}
			};
			newOtherSendButton.addEventListener("click", e => {
				showDialog(dialog, 0, sendButton.textContent, () => {
					// ポップアップメニューを出すため一時的に元の送信ボタンを戻す
					sendButton.style.display = display;
					otherSendButton.style.display = display;
					newSendButton.style.display = "none";
					newOtherSendButton.style.display = "none";
					otherSendButton.focus();
					otherSendButton.dispatchEvent(new MouseEvent("mousedown"));
					guardEvents.forEach(type => document.addEventListener(type, guardOriginal, true));
				});
			});
			otherSendButton.addEventListener("blur", hideOriginal);
		}
	}

	// アドレスの分割
	function splitAddress(str) {
		const ret = [];
		let cur = "";
		let quote = false;
		for (let i = 0; i < str.length; i++) {
			const c = str[i];
			if (quote && c === "\\" && i + 1 < str.length) {
				cur += c + str[++i];
				continue;
			}
			if (c === '"') {
				quote = !quote;
			}
			if (!quote && (c === "," || c === ";")) {
				ret.push(cur);
				cur = "";
				continue;
			}
			cur += c;
		}
		ret.push(cur);
		return ret;
	}

	// 添付ファイル追加中の判定
	function isAttaching(composeWindow) {
		return !!composeWindow.querySelector("div[style^='width'][style*='%;']");
	}

	// 送信内容の取得
	function getComposeData(composeWindow) {
		const data = {from: "", to: [], cc: [], bcc: [], subject: "", attachments: []};

		// 差出人
		const from = composeWindow.querySelector("input[name='from']");
		if (from && from.value) {
			data.from = from.value;
		}

		// 宛先
		function addAddress(arr, addrs, name) {
			name = (name) ? name.trim() : "";
			splitAddress(addrs).forEach(addr => {
				addr = addr.trim();
				if (!name && !addr) {
					return;
				}
				arr.push({addr: addr, name: name});
			});
		}
		["to", "cc", "bcc"].forEach(type => {
			const a = data[type];
			const elms = composeWindow.querySelectorAll(`input[name='${type}']`);
			if (elms.length > 0) {
				elms.forEach(elm => {
					if (elm.value) {
						addAddress(a, elm.value, null);
					}
				});
			} else {
				composeWindow.querySelectorAll(`div[name='${type}'] div[data-hovercard-id]`).forEach(elm => {
					if (!elm.dataset.name && !elm.dataset.hovercardId) {
						return;
					}
					if (!elm.dataset.name || elm.dataset.name == elm.dataset.hovercardId) {
						addAddress(a, elm.dataset.hovercardId, null);
					} else {
						addAddress(a, elm.dataset.hovercardId, elm.dataset.name);
					}
				});
				composeWindow.querySelectorAll(`div[name='${type}'] span[peoplekit-id]`).forEach(span => {
					if (span.textContent) {
						addAddress(a, span.textContent, null);
					}
				});
			}
		});

		// 件名
		const subject = composeWindow.querySelector(SUBJECT_SELECTOR);
		if (subject && subject.value && subject.value.trim()) {
			data.subject = subject.value;
		}

		// 添付ファイル
		composeWindow.querySelectorAll("input[name='attach']").forEach(a => {
			const attach = a.nextElementSibling;
			if (!attach) {
				return;
			}
			const name = attach.firstElementChild;
			if (name && name.textContent) {
				data.attachments.push({name: name.textContent, info: (name.nextElementSibling) ? name.nextElementSibling.textContent : null});
			} else if (attach.textContent) {
				data.attachments.push({name: "", info: attach.textContent});
			}
		});
		return data;
	}

	// 送信内容の比較用文字列
	function getSnapshot(data) {
		const addrs = list => [...new Set(list.map(a => a.addr))].sort();
		return JSON.stringify([data.from, addrs(data.to), addrs(data.cc), addrs(data.bcc), data.subject,
			data.attachments.map(a => a.name || a.info)]);
	}

	// 送信確認ダイアログの表示
	function showDialog(composeWindow, delay, sendText, callback, changed) {
		if (document.querySelector(".gsc-modal")) {
			return;
		}
		if (isAttaching(composeWindow)) {
			// 添付ファイル追加中
			return;
		}

		const data = getComposeData(composeWindow);
		const snapshot = getSnapshot(data);
		const domains = getOwnDomains(composeWindow);

		function createCheck(...contents) {
			return createElement("label", null, createElement("input", {type: "checkbox", class: "gsc-check"}), ...contents);
		}
		function createAddress(a) {
			const addr = createElement("span", {class: "gsc-mail-addr"}, visibleText(a.addr));
			const elm = (a.name) ? createElement("span", null, createElement("span", null, visibleText(a.name)), " <", addr, ">") : addr;
			if (!isOwnDomain(domains, getDomain(a.addr))) {
				// 別ドメインは色を変更
				return createElement("span", {class: "gsc-diff-domain"}, elm);
			}
			return elm;
		}

		// ダイアログの追加
		const contents = createElement("div", {class: "gsc-contents"});
		if (changed) {
			contents.append(createElement("p", {class: "gsc-notice"}, chrome.i18n.getMessage("warn_changed")));
		}
		if (data.from && composeWindow.querySelector(FROM_SELECTOR)) {
			contents.append(createElement("div", {id: "gsc-from"},
				createElement("h3", null, chrome.i18n.getMessage("from")),
				createCheck(visibleText(data.from)),
				createElement("hr")));
		}
		const recipients = createElement("div", null, createElement("h3", null, chrome.i18n.getMessage("recipients")));
		[["to", "To"], ["cc", "Cc"], ["bcc", "Bcc"]].forEach(([type, title]) => {
			if (!data[type].length) {
				return;
			}
			const p = createElement("p", {id: `gsc-${type}`}, title, createElement("br"));
			data[type].forEach(a => p.append(createCheck(createAddress(a)), createElement("br")));
			recipients.append(p);
		});
		recipients.append(createElement("hr"));
		contents.append(recipients);
		contents.append(createElement("div", null,
			createElement("h3", null, chrome.i18n.getMessage("subject")),
			createCheck((data.subject) ? visibleText(data.subject) : createElement("span", {class: "gsc-none-data"}, chrome.i18n.getMessage("no_subject"))),
			createElement("hr")));
		const attachments = createElement("div", null, createElement("h3", null, chrome.i18n.getMessage("attach")));
		if (data.attachments.length > 0) {
			data.attachments.forEach(a => {
				const file = [];
				if (a.name) {
					file.push(createElement("span", {class: "gsc-attach-file"}, visibleText(a.name)));
					if (a.info !== null) {
						file.push(" " + visibleText(a.info));
					}
				} else {
					file.push(visibleText(a.info));
				}
				attachments.append(createCheck(...file), createElement("br"));
			});
		} else {
			attachments.append(createElement("label", {class: "gsc-none-data"}, chrome.i18n.getMessage("no_attach")));
		}
		contents.append(attachments);

		const confirmSend = createElement("button", {id: "gsc-confirm-send", disabled: ""}, sendText);
		const cancelSend = createElement("button", {id: "gsc-cancel-send"}, chrome.i18n.getMessage("cancel"));
		const overlay = createElement("div", {class: "gsc-overlay"},
			createElement("div", {class: "gsc-modal", tabindex: "0"},
				createElement("h2", null, chrome.i18n.getMessage("title")),
				contents,
				createElement("div", {class: "gsc-control"}, confirmSend, " ", cancelSend)));
		const modal = createElement("div", null, overlay);
		document.body.appendChild(modal);
		modal.querySelector(".gsc-modal").focus();

		modal.querySelectorAll(".gsc-check").forEach(checkbox => {
			checkbox.addEventListener("change", () => {
				const allChecked = modal.querySelectorAll(".gsc-check");
				confirmSend.disabled = !Array.from(allChecked).every(cb => cb.checked);
			});
		});

		function send() {
			modal.remove();
			if (isAttaching(composeWindow) || getSnapshot(getComposeData(composeWindow)) !== snapshot) {
				// 確認した内容から変わっている場合は再確認
				showDialog(composeWindow, delay, sendText, callback, true);
				return;
			}
			if (callback) {
				callback();
			}
		}

		confirmSend.addEventListener("click", (e) => {
			if (sendInterval) {
				return;
			}
			if (delay === 0) {
				send();
				return;
			}
			e.stopPropagation();
			let time = delay;
			confirmSend.textContent = time;
			sendInterval = setInterval(() => {
				time--;
				confirmSend.textContent = time;
				if (time <= 0) {
					clearInterval(sendInterval);
					sendInterval = null;
					send();
				}
			}, 1000);
		});

		cancelSend.addEventListener("click", e => {
			if (!sendInterval) {
				modal.remove();
			}
		});

		overlay.addEventListener("click", e => {
			if (sendInterval) {
				clearInterval(sendInterval);
				sendInterval = null;
				confirmSend.textContent = sendText;
			}
		});
	}
})();
