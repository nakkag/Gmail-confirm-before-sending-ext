const DELAY_DEFAULT = 3;
const DOMAIN_REGEXP = /^(?:[a-z0-9][a-z0-9-]*\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/;

document.querySelectorAll('[data-locale]').forEach(elem => {
  elem.innerText = chrome.i18n.getMessage(elem.dataset.locale)
})

let statusTimer = null;
function showStatus(message) {
	const status = document.getElementById('status');
	status.textContent = message;
	clearTimeout(statusTimer);
	statusTimer = setTimeout(function() {
		status.textContent = '';
	}, 5000);
}

// ドメインの正規化
function normalizeDomain(str) {
	if (/[\/\\:?#@%\[\]]/.test(str)) {
		return '';
	}
	let host = '';
	try {
		host = new URL(`http://${str}`).hostname;
	} catch (e) {
		return '';
	}
	return DOMAIN_REGEXP.test(host) ? host : '';
}

document.addEventListener('DOMContentLoaded', () => {
	chrome.storage.sync.get({
		delay: DELAY_DEFAULT,
		disableAutocompleteType: 1,
		ownDomains: []
	}, function(items) {
		let delay = items.delay;
		if (!Number.isInteger(delay) || delay < 0 || delay > 999) {
			delay = DELAY_DEFAULT;
		}
		document.getElementById('delay').value = delay;
		const type = [0, 1, 2].includes(items.disableAutocompleteType) ? items.disableAutocompleteType : 1;
		document.querySelector(`input[type='radio'][value='${type}']`).checked = true;
		if (Array.isArray(items.ownDomains)) {
			document.getElementById('own-domains').value = items.ownDomains.filter(d => typeof d === 'string').join(', ');
		}
	});
});

document.getElementById('save').addEventListener('click', () => {
	let delay = parseInt(document.getElementById('delay').value);
	if (!Number.isInteger(delay) || delay < 0 || delay > 999) {
		delay = DELAY_DEFAULT;
	}
	const ownDomains = [];
	const invalid = [];
	document.getElementById('own-domains').value.split(/[\s,;]+/).forEach(str => {
		str = str.replace(/^@/, '');
		if (!str) {
			return;
		}
		const domain = normalizeDomain(str);
		if (!domain) {
			invalid.push(str);
		} else if (!ownDomains.includes(domain)) {
			ownDomains.push(domain);
		}
	});
	if (invalid.length > 0) {
		showStatus(chrome.i18n.getMessage("option_message_invalid_domain", invalid.join(', ')));
		return;
	}
	const checked = document.querySelector("input[type='radio']:checked");
	chrome.storage.sync.set({
		delay: delay,
		disableAutocompleteType: checked ? parseInt(checked.value) : 1,
		ownDomains: ownDomains
	}, function() {
		document.getElementById('delay').value = delay;
		document.getElementById('own-domains').value = ownDomains.join(', ');
		showStatus(chrome.i18n.getMessage("option_message_save"));
	});
});
