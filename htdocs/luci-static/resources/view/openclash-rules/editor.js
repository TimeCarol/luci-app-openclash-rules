'use strict';
'require view';
'require rpc';

const config = 'openclash_rules';
const candidates = rpc.declare({object:'openclash-rules', method:'candidates', reject:true});
const observe = rpc.declare({object:'openclash-rules', method:'observe', params:['host'], reject:true});
const regions = {ALL:'全部',HK:'香港',TW:'台湾',JP:'日本',SG:'新加坡',US:'美国'};
const syncNow = rpc.declare({object:'openclash-rules', method:'sync', reject:true});
const catalog = rpc.declare({object:'openclash-rules', method:'catalog', reject:true});
const getPlan = rpc.declare({object:'openclash-rules', method:'plan', reject:true});
const applyPlan = rpc.declare({
	object:'openclash-rules', method:'apply', params:['fingerprint'], reject:true
});
const getStatus = rpc.declare({object:'openclash-rules', method:'status', reject:true});
const readDraft = rpc.declare({
	object: 'uci', method: 'get', params: ['config', 'section'],
	expect: { values: {} }, reject: true
});
const writeDraft = rpc.declare({
	object: 'uci', method: 'set', params: ['config', 'section', 'values'], reject: true
});
const commitDraft = rpc.declare({
	object: 'uci', method: 'commit', params: ['config'], reject: true
});
const builtins = ['DIRECT', 'REJECT'];
const kinds = ['DOMAIN', 'DOMAIN-SUFFIX'];

function validName(s) {
	return typeof s === 'string' && s.length && s === s.trim() &&
		!builtins.concat(['GLOBAL','PASS','COMPATIBLE','REJECT-DROP']).includes(s) &&
		!/[,$\x00-\x1f\x7f]/.test(s) && !s.includes('://');
}

function domain(s) {
	if (typeof s !== 'string' || /[^a-zA-Z0-9.-]/.test(s)) return '';
	const name = s.toLowerCase().replace(/\.$/, '');
	return name.length <= 253 && !/^[0-9.]+$/.test(name) &&
		name.split('.').every(v => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v)) ? name : '';
}

function parse(data, diagnose=false) {
	const d = JSON.parse(data || '{"version":1,"groups":[],"rules":[]}');
	if (d.version !== 1 || !Array.isArray(d.groups) || !Array.isArray(d.rules) ||
		!d.groups.every(validName) || new Set(d.groups).size !== d.groups.length ||
		!d.rules.every(r => kinds.includes(r.type) && domain(r.domain) && domain(r.domain) === r.domain &&
			typeof r.enabled === 'boolean' && typeof r.target === 'string' &&
			(diagnose || builtins.includes(r.target) || d.groups.includes(r.target))))
		throw new Error('草稿格式无效，已停止编辑。');
	if (d.sources === undefined) d.sources = [];
	if (!Array.isArray(d.sources) || d.sources.some(s => typeof s.id !== 'string' ||
		typeof s.target !== 'string' || (!diagnose && !builtins.concat(d.groups).includes(s.target))) ||
		new Set(d.sources.map(s=>s.id)).size !== d.sources.length)
		throw new Error('来源配置无效');
	if (d.regions === undefined) d.regions = d.groups.map(()=> 'ALL');
	if (!Array.isArray(d.regions) || d.regions.length !== d.groups.length ||
		!d.regions.every(r=>Object.keys(regions).includes(r))) throw new Error('地区配置无效');
	return d;
}

function portable(d, items) {
	if (d.sources.some(s=>!items.some(item=>item.id===s.id))) throw new Error('来源不存在');
	return {version:1,groups:d.groups.slice(),regions:d.regions.slice(),
		rules:d.rules.map(({type,domain,target,enabled})=>({type,domain,target,enabled})),
		sources:d.sources.map(({id,target})=>({id,target}))};
}

function migration(text, draft, items) {
	if (new TextEncoder().encode(text).length > 65536) throw new Error('输入超过 64 KiB');
	const data = JSON.parse(text);
	const notes = [];
	let next;
	if ('version' in data) {
		next = portable(parse(text),items);
		notes.push('插件备份将替换当前策略');
	} else {
		const user = data.user;
		if (!user || !Array.isArray(user.rules) || !Array.isArray(user['proxy-groups'] || []))
			throw new Error('旧配置格式无效');
		next = portable(draft,items);
		notes.push('保留插件策略，追加用户例外');
		if ('subscription' in data) notes.push('订阅项未迁移');
		if (Object.keys(data).some(k=>!['user','subscription'].includes(k)) ||
			Object.keys(user).some(k=>!['rules','proxy-groups'].includes(k))) notes.push('其他字段和脚本未迁移');
		const seen = new Set();
		for (const g of user['proxy-groups'] || []) {
			if (!g || g.type !== 'select') { notes.push('非手选分组未迁移'); continue; }
			if (!validName(g.name) || seen.has(g.name)) throw new Error('用户分组无效或重复');
			seen.add(g.name);
			if (next.groups.includes(g.name)) notes.push('沿用分组 '+g.name);
			else { next.groups.push(g.name); next.regions.push('ALL'); }
			if (Object.keys(g).length > 2) notes.push(g.name+' 的旧节点和筛选条件未迁移');
		}
		user.rules.forEach((line,i)=>{
			const parts = typeof line === 'string' ? line.split(',').map(s=>s.trim()) : [];
			const [type,host,target] = parts;
			const name = domain(host);
			if (parts.length !== 3 || !kinds.includes(type) || !name) {
				notes.push('用户规则 '+(i+1)+' 未迁移');
				return;
			}
			if (!next.rules.some(r=>r.type===type && r.domain===name && r.target===target))
				next.rules.push({type,domain:name,target,enabled:true});
		});
	}
	if (draft.daily !== undefined) next.daily = draft.daily;
	const clean = JSON.stringify(next);
	if (new TextEncoder().encode(clean).length > 32768) throw new Error('草稿超出 32 KiB');
	return {next:parse(clean),notes};
}

function regionMenu(label, value, counts) {
	const menu = select(label,Object.keys(regions));
	for (const o of menu.options)
		o.textContent = regions[o.value]+(counts ? ' '+counts[o.value]+' 个节点' : '');
	menu.value = value;
	return menu;
}

function covers(r, host) {
	return r.domain === host || (r.type === 'DOMAIN-SUFFIX' && host.endsWith('.'+r.domain));
}

function match(d, host) {
	const hits = [];
	d.rules.forEach((r,i)=>{
		if (r.enabled && covers(r,host)) hits.push('第 '+(i+1)+' 条走 '+r.target);
	});
	return hits.length ? hits.join('，随后匹配') : d.sources.length ? '待核对规则集' : '交回订阅';
}

function diagnose(d, items) {
	const warnings = [], errors = [];
	const names = new Map();
	for (const name of d.groups) {
		const key = name.toLowerCase();
		if (names.has(key)) warnings.push(name+' 与 '+names.get(key)+' 仅大小写不同，建议改名');
		names.set(key,name);
	}
	const targets = new Set(builtins.concat(d.groups));
	d.rules.forEach((r,i)=>{
		if (!targets.has(r.target)) errors.push('第 '+(i+1)+' 条分组不存在，请编辑去向');
		if (!r.enabled) return;
		const j = d.rules.findIndex((a,k)=>k<i && a.enabled && covers(a,r.domain) &&
			(a.type === 'DOMAIN-SUFFIX' || a.type === r.type));
		if (j < 0) return;
		const a = d.rules[j];
		if (a.type === r.type && a.domain === r.domain && a.target === r.target)
			warnings.push('第 '+(i+1)+' 条与第 '+(j+1)+' 条重复，可停用第 '+(i+1)+' 条');
		else warnings.push('第 '+(j+1)+' 条遮挡第 '+(i+1)+' 条，请核对例外顺序');
	});
	for (const s of d.sources) {
		if (!targets.has(s.target)) errors.push(s.id+' 分组不存在，请重新选择去向');
		if (!items.some(item=>item.id===s.id)) errors.push(s.id+' 来源缺失');
	}
	return {errors,warnings};
}

function el(tag, attrs, ...children) {
	const node = document.createElement(tag);
	for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, value);
	node.append(...children);
	return node;
}

/* Lucide icons, https://lucide.dev
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The following Lucide icons are derived from the Feather project:

arrow-down, arrow-left, arrow-right, arrow-up, check, monitor, moon, plus, sun, x

The MIT License (MIT) (for the icons listed above)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
function icon(name) {
	const paths = {
		auto:'M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2 M8 21h8 M12 17v4',
		light:'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M12 2v2 M12 20v2 m-7.07-17.07 1.41 1.41 M17.66 17.66l1.41 1.41 M2 12h2 M20 12h2 M6.34 17.66l-1.41 1.41 M19.07 4.93l-1.41 1.41',
		dark:'M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401',
		up:'m5 12 7-7 7 7 M12 19V5', down:'M12 5v14 m7-7-7 7-7-7',
		next:'M5 12h14 m-7-7 7 7-7 7', back:'m12 19-7-7 7-7 M19 12H5',
		plus:'M5 12h14 M12 5v14', remove:'M18 6 6 18 M6 6l12 12', check:'M20 6 9 17l-5-5',
		edit:'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z M15 5l4 4'
	};
	const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
	svg.setAttribute('viewBox','0 0 24 24');
	svg.setAttribute('aria-hidden','true');
	const path = document.createElementNS(svg.namespaceURI,'path');
	path.setAttribute('d',paths[name]);
	svg.append(path);
	return svg;
}

function themePicker(root) {
	const key = 'openclash-rules.theme';
	const modes = {auto:'跟随 LuCI', light:'浅色', dark:'深色'};
	const picker = el('div',{class:'ocr-theme',role:'group','aria-label':'配色'});
	function apply(mode) {
		root.dataset.theme = mode;
		for (const b of picker.children) b.setAttribute('aria-pressed',String(b.value===mode));
	}
	for (const [value,label] of Object.entries(modes)) {
		const b = el('button',{type:'button',value,title:label},icon(value),label);
		b.onclick = ()=>{
			apply(value);
			try { localStorage.setItem(key,value); } catch (_) { /* Current view only. */ }
		};
		picker.append(b);
	}
	let saved;
	try { saved = localStorage.getItem(key); } catch (_) { /* Storage is optional. */ }
	apply(Object.keys(modes).includes(saved) ? saved : 'auto');
	return picker;
}

function field(label, placeholder) {
	return el('input', { type: 'text', 'aria-label': label, placeholder, autocomplete: 'off' });
}

function select(label, choices) {
	return el('select', { 'aria-label': label }, ...choices.map(c => el('option', {value:c}, c)));
}

function form(handler, ...children) {
	const f = el('form', {class:'ocr-flex'}, ...children);
	f.onsubmit = ev => { ev.preventDefault(); handler(); };
	return f;
}

return view.extend({
	handleSaveApply: null, handleSave: null, handleReset: null,
	load: () => Promise.all([readDraft(config, 'draft'), catalog()]),
	render: function([values, library]) {
		let raw = values.data || '';
		let draft = parse(raw,true), before = parse(raw,true), editing = null;
		const writable = !!L.hasViewPermission();
		const status = el('span', {role:'status'}, writable ? '本地草稿' : '只读');
		const groups = el('div', {class:'ocr-groups'});
		const list = el('div', {class:'ocr-list'});
		const search = field('搜索规则源', '搜索服务、来源或格式');
		const sources = el('div', {class:'ocr-sources'});
		const sourceTitle = el('b');
		const selected = el('input',{type:'checkbox'});
		const daily = el('input', {type:'checkbox'});
		daily.checked = draft.daily === true;
		daily.onchange = () => { draft.daily = daily.checked; refresh(); };
		const sync = el('button', {type:'button'}, '立即同步');
		const libraryPanel = el('div', {class:'ocr-library'},
			el('div',{class:'ocr-flex'},search,el('label',{},selected,' 只看已选'),sourceTitle),sources,
			el('label',{class:'ocr-daily'},daily,' 每日 04:20 自动同步'));
		function showSources() {
			sourceTitle.textContent = '已选服务 ' + draft.sources.length + ' / ' + library.items.length;
			sources.replaceChildren();
			const q = search.value.toLowerCase().trim();
			for (const item of library.items) {
				if (selected.checked && !draft.sources.some(s=>s.id===item.id)) continue;
				if (![item.name,item.id,item.format,item.license].join(' ').toLowerCase().includes(q)) continue;
				const label = el('summary', {}, item.name);
				const details = el('details', {}, label, el('small', {}, item.license),
					el('div', {}, el('a', {href:item.url, target:'_blank', rel:'noreferrer'}, '原始清单')));
				for (const entry of item.local || []) details.append(el('div',{},'补充 '+entry));
				for (const entry of item.exclude || []) details.append(el('div',{},'排除 '+entry));
				const chooser = select(item.name + ' 规则去向',[''].concat(builtins, draft.groups));
				chooser.options[0].textContent = '未启用';
				const binding = draft.sources.find(s => s.id === item.id);
				chooser.value = binding ? binding.target : '';
				chooser.onchange = () => {
					if (!chooser.value) draft.sources = draft.sources.filter(s=>s.id !== item.id);
					else if (binding) binding.target = chooser.value;
					else draft.sources.push({id:item.id,target:chooser.value});
					refresh();
				};
				const row = el('div',{class:'ocr-source'},details,chooser);
				details.append(el('small',{},'格式 '+item.format));
				const result = (library.report || {})[item.id];
				if (result) {
					const state = {pending:'待应用',refreshed:'已刷新',unchanged:'无变化',error:'失败'};
					const last = result.last_success ? new Date(result.last_success*1000).toLocaleString() : '暂无';
					const diff = result.message || (result.count+' 条，新增 '+result.added+'，移除 '+result.removed);
					row.append(el('small',{class:'ocr-state'},state[result.state]+'，'+diff+'。上次成功 ' +last));
				}
				sources.append(row);
			}
			if (!sources.children.length) sources.append(el('p',{},'没有匹配的规则源'));
		}
		search.oninput = selected.onchange = showSources;
		const group = field('新分组名称', '例如 游戏');
		const newArea = regionMenu('新分组地区','ALL');
		const host = field('规则域名', '域名，例如 api.example.org');
		const type = select('匹配类型', kinds);
		const target = select('规则去向', builtins);
		type.options[0].textContent = '仅此域名';
		type.options[1].textContent = '含所有子域名';
		const query = field('查询域名', '查询域名');
		const active = el('strong', {'data-result':'', 'aria-live':'polite'});
		const prior = el('span');
		const diagnosis = el('div',{class:'ocr-diagnosis'});
		const observed = el('div',{class:'ocr-observed','aria-live':'polite'});
		let request = 0;
		const lookup = button('查询运行状态','查询运行状态',async()=>{
			const q = domain(query.value.trim());
			if (!q) return;
			const id = ++request;
			observed.textContent = '查询中';
			try {
				const result = await observe(q);
				if (request !== id) return;
				const states = {empty:'无当前连接记录',denied:'控制接口拒绝访问',unsupported:'内核接口不兼容',
					offline:'内核离线或响应超限',timeout:'请求超时'};
				const loaded = Number.isInteger(result.loaded) ? '已加载 '+result.loaded+' 条，' : '';
				observed.textContent = loaded+(result.state==='observed' ?
					'实际出口为 '+result.targets.join('、') : states[result.state] || result.error || '接口不可用');
			} catch (_) { if (request === id) observed.textContent = '接口不可用'; }
		});
		const controls = el('fieldset', {class:'ocr-work'});
		controls.disabled = !writable;
		const save = el('button', {type:'button',class:'ocr-primary'}, '保存草稿');
		const review = el('button', {type:'button'}, '查看应用差异');
		const changes = el('div', {class:'ocr-changes'});
		const submit = el('button', {type:'submit'}, '添加规则');
		const nameSubmit = el('button',{type:'submit'},icon('plus'),'添加分组');
		let renaming = null;

		function button(text, title, fn, disabled=false) {
			const b = el('button', {type:'button',title,'aria-label':title}, text);
			b.disabled = disabled;
			b.onclick = fn;
			return b;
		}

		function preview() {
			request++;
			observed.textContent = '';
			const q = domain(query.value.trim());
			lookup.disabled = !q;
			active.textContent = q ? match(draft, q) : query.value ? '域名格式无效' : '待查询';
			prior.textContent = q && match(before,q)!==match(draft,q) ? '已保存的配置 ' + match(before, q) : '';
		}
		query.oninput = preview;

		function cancelEdit() {
			editing = null;
			submit.textContent = '添加规则';
			host.value = '';
			cancel.hidden = true;
			setNextLabel();
		}
		const cancel = button('取消', '取消编辑', cancelEdit);
		cancel.hidden = true;
		function cancelRename() {
			renaming = null;
			group.value = '';
			nameSubmit.replaceChildren(icon('plus'),'添加分组');
			newArea.value = 'ALL';
			resetName.hidden = true;
			setNextLabel();
		}
		const resetName = button('取消', '取消改名', cancelRename);
		resetName.hidden = true;

		const transfer = el('textarea',{'aria-label':'迁移数据',rows:5,spellcheck:'false',
			placeholder:'策略 JSON 或旧配置片段'});
		const check = el('div',{class:'ocr-import'});
		let generation = 0, rollback;
		function invalidate() { generation++; check.replaceChildren(); }
		transfer.oninput = invalidate;
		const undo = button('撤销导入','撤销导入',()=>{
			draft = rollback;
			undo.disabled = true;
			cancelEdit(); cancelRename(); refresh();
		},true);
		const exportPolicy = button('导出策略','导出策略',()=>{
			invalidate();
			try {
				transfer.value = JSON.stringify(portable(draft,library.items));
				transfer.select();
			} catch (_) { check.textContent = '来源缺失，无法导出'; }
		});
		function summary(title, policy) {
			const lines = policy.groups.map((g,i)=>g+' 使用'+regions[policy.regions?.[i] || 'ALL']);
			const rules = policy.rules.map((r,i)=>(i+1)+'. '+(typeof r === 'string' ? r :
				(r.enabled?'':'停用 ')+[r.type,r.domain,r.target].join(',')));
			const bindings = (policy.sources||[]).map(s=>s.id+' 使用 '+s.target);
			return el('section', {}, el('h3',{},title),
				el('pre',{},lines.concat(rules,bindings).join('\n') || '空'));
		}
		const inspect = button('预览导入','预览导入',async()=>{
			invalidate();
			const id = generation;
			try {
				const {next,notes} = migration(transfer.value,draft,library.items);
				const counts = next.groups.length ? await candidates() : {};
				if (id !== generation) return;
				if (counts.error) throw new Error();
				const after = el('div');
				const accept = button('确认导入草稿','确认导入草稿',()=>{
					if (id !== generation || controls.disabled || accept.disabled) return;
					if (JSON.stringify(draft) !== JSON.stringify(next)) {
						rollback = draft;
						undo.disabled = false;
						draft = next;
					}
					cancelEdit(); cancelRename(); refresh();
				});
				const warning = el('p');
				function compare() {
					accept.disabled = next.regions.some(r=>!(counts[r]>0));
					warning.textContent = accept.disabled ? '没有可核对的静态节点，请重新选择地区' : '';
					after.replaceChildren(summary('导入后',next));
				}
				check.append(el('p',{},notes.join('。')));
				next.groups.forEach((name,i)=>{
					const menu = regionMenu('映射地区 '+name,next.regions[i],counts);
					menu.onchange = ()=>{ next.regions[i] = menu.value; compare(); };
					check.append(el('label',{},name+' ',menu));
				});
				compare();
				check.append(el('div',{class:'ocr-diff'},summary('当前草稿',draft),after),warning,accept);
			} catch (_) {
				if (id === generation) check.textContent = '无法导入，请核对版本、分组、来源、数据大小和订阅';
			}
		});
		const migrationPanel = el('details',{class:'ocr-library'},el('summary',{},'备份与迁移'),
			transfer,el('div',{class:'ocr-flex'},exportPolicy,inspect,undo),check);

		function refresh() {
			invalidate();
			daily.checked = draft.daily === true;
			showSources();
			changes.replaceChildren();
			const previous = target.value;
			target.replaceChildren(...builtins.concat(draft.groups).map(t => el('option',{value:t},t)));
			if (builtins.includes(previous) || draft.groups.includes(previous)) target.value = previous;
			groups.replaceChildren();
			draft.groups.forEach((name,index) => {
				const area = regionMenu('地区 '+name,draft.regions[index]);
				area.onchange = ()=>{ draft.regions[index] = area.value; refresh(); };
				const used = draft.rules.concat(draft.sources).filter(r => r.target === name).length;
				const pending = (editing || host.value.trim()) && target.value===name;
				const remove = button(icon('remove'), '删除分组 ' + name, () => {
					draft.regions.splice(index,1);
					draft.groups.splice(draft.groups.indexOf(name), 1);
					if (renaming === name) cancelRename();
					refresh();
				}, used || pending);
				if (used || pending) remove.title = '先解除规则引用再删除';
				groups.append(el('div', {class:'ocr-tag'},el('b',{},name),area,
					el('span',{class:'ocr-meta'},used ? used+' 处引用' : '尚未使用'),
					el('div',{class:'ocr-tools'},button(icon('edit'), '改名 ' + name, () => {
					renaming = name;
					nameSubmit.textContent = '确认修改';
					newArea.value = area.value;
					resetName.hidden = false;
					group.value = name;
					setNextLabel();
					group.select();
				}), remove)));
			});
			list.replaceChildren();
			if (!draft.rules.length) list.append(el('p',{},'暂无本地规则'));
			draft.rules.forEach((r,i) => {
				const n = i + 1;
				const toggle = el('input', {type:'checkbox','aria-label':'启用第 '+n+' 条'});
				toggle.checked = r.enabled;
				toggle.onchange = () => { r.enabled = toggle.checked; refresh(); list.children[i].querySelector('input').focus(); };
				const move = offset => {
					draft.rules.splice(i,1);
					draft.rules.splice(i+offset,0,r);
					refresh();
					list.children[i+offset].querySelector('input').focus();
				};
				const actions = el('div',{class:'ocr-tools'},
					button(icon('up'),'上移第 '+n+' 条',()=>move(-1),i===0),
					button(icon('down'),'下移第 '+n+' 条',()=>move(1),n===draft.rules.length),
					button(icon('edit'),'编辑第 '+n+' 条',()=>{
						editing = r;
						type.value = r.type;
						host.value = r.domain;
						target.value = r.target;
						submit.textContent = '更新规则';
						cancel.hidden = false;
						setNextLabel();
						host.focus();
					}),
					button(icon('remove'),'删除第 '+n+' 条',()=>{
						if (editing === r) cancelEdit();
						draft.rules.splice(i,1);
						refresh();
					}));
				list.append(el('div',{class:'ocr-row'+(r.enabled?'':' ocr-off')},
					el('label',{},toggle,' '+n),el('code',{},r.type),el('b',{},r.domain),el('span',{},r.target),actions));
			});
			const {errors,warnings} = diagnose(draft,library.items);
			diagnosis.replaceChildren(...errors.concat(warnings).map(msg=>el('div',{},msg)));
			for (const s of draft.sources.filter(s=>!library.items.some(item=>item.id===s.id))) {
				diagnosis.append(button('移除 '+s.id,'移除 '+s.id,()=>{
					draft.sources = draft.sources.filter(item=>item!==s);
					refresh();
				}));
			}
			save.disabled = !writable || errors.length || JSON.stringify(draft) === JSON.stringify(before);
			review.disabled = errors.length || !raw || !save.disabled;
			sync.disabled = errors.length || !writable || !raw || !save.disabled || !draft.sources.length;
			status.textContent = !writable ? '只读' : JSON.stringify(draft)!==JSON.stringify(before) ?
				'尚未保存' : raw ? '草稿已保存' : '新建配置';
			showStep(errors,warnings);
			preview();
		}
		const names = form(() => {
			const name = group.value.trim();
			if (!validName(name) || (draft.groups.includes(name) && name !== renaming)) {
				status.textContent = '分组名重复、保留或无效';
				group.focus();
				return;
			}
			const updateSelection = renaming === target.value;
			if (renaming) {
				draft.regions[draft.groups.indexOf(renaming)] = newArea.value;
				draft.groups[draft.groups.indexOf(renaming)] = name;
				draft.rules.concat(draft.sources).forEach(r => { if (r.target === renaming) r.target = name; });
			} else { draft.groups.push(name); draft.regions.push(newArea.value); }
			cancelRename();
			refresh();
			if (updateSelection) target.value = name;
		}, el('label',{},'分组名称',group), el('label',{},'候选节点地区',newArea),nameSubmit,resetName);
		const inputs = form(() => {
			const value = domain(host.value.trim());
			if (!value) {
				status.textContent = '请输入有效的 ASCII 域名';
				host.focus();
				return;
			}
			const rule = { type:type.value, domain:value, target:target.value };
			if (editing) Object.assign(editing,rule);
			else draft.rules.push({ ...rule, enabled:true });
			cancelEdit();
			refresh();
		}, el('label',{},'匹配范围',type), el('label',{},'域名',host), el('label',{},'去向',target), submit, cancel);

		save.onclick = async () => {
			if (!writable || controls.disabled) return;
			const next = JSON.stringify(draft);
			if (new TextEncoder().encode(next).length > 32768) {
				status.textContent = '草稿超出 32 KiB';
				return;
			}
			controls.disabled = true;
			try {
				if (((await readDraft(config,'draft')).data || '') !== raw) {
					status.textContent = '草稿已变化，请刷新后核对';
					return;
				}
				await writeDraft(config, 'draft', {data:next});
				await commitDraft(config);
				raw = next;
				before = parse(raw);
				refresh();
				status.textContent = '草稿已保存';
			} catch (_) {
				status.textContent = '保存未确认，请检查权限和存储空间';
			} finally { controls.disabled = false; }
		};

		async function follow(syncing=false) {
			for (let i = 0; i < (syncing ? 450 : 45); i++) {
				await new Promise(resolve => setTimeout(resolve, 2000));
				const result = await getStatus();
				if (result.state === 'done') return result.message || '已应用并核对运行配置';
				if (result.state === 'failed') return result.message;
			}
			return '操作状态未确认，请核对 OpenClash';
		}
		sync.onclick = async () => {
			if (controls.disabled || sync.disabled) return;
			controls.disabled = true;
			changes.replaceChildren();
			status.textContent = '正在同步';
			try {
				const result = await syncNow();
				status.textContent = result.error || await follow(true);
				library = await catalog();
				showSources();
				updateActions();
			} catch (_) {
				status.textContent = '同步状态未确认';
			} finally { controls.disabled = !writable; }
		};
		review.onclick = async () => {
			changes.replaceChildren();
			controls.disabled = true;
			try {
				const plan = await getPlan();
				if (plan.error || !plan.changed) {
					todo.textContent = plan.error || '当前覆写与草稿一致';
					status.textContent = plan.error || '覆写文件无变化';
					return;
				}
				const confirm = button('确认应用并重启 OpenClash','确认应用并重启 OpenClash', async () => {
					if (!writable || controls.disabled || !confirm.isConnected) return;
					controls.disabled = true;
					changes.replaceChildren();
					status.textContent = '正在应用';
					todo.hidden = false;
					todo.textContent = '正在应用，请等待重启完成';
					try {
						const result = await applyPlan(plan.fingerprint);
						status.textContent = result.error || await follow();
					} catch (_) {
						status.textContent = '状态未确认，请检查服务';
					} finally { controls.disabled = false; updateActions(); todo.textContent = status.textContent; }
				});
				changes.append(el('div', {class:'ocr-diff'}, summary('当前覆写', plan.before),
					summary('待应用',plan.after)), el('p',{},'重启会短暂中断连接。'),
					confirm, button('取消','取消应用',()=>{ changes.replaceChildren(); updateActions(); }));
				confirm.classList.add('ocr-primary');
				updateActions();
				changes.scrollIntoView({block:'nearest'});
			} catch (_) {
				status.textContent = '无法读取部署预览';
			} finally { controls.disabled = !writable; }
		};

		const labels = ['设置分组','选择服务','检查分流','核对应用'];
		const root = el('div',{class:'ocr'});
		const steps = labels.map((label,i)=>{
			const b = button(label,label,()=>go(i));
			b.prepend(el('span',{'aria-hidden':'true'},String(i+1)));
			return b;
		});
		const heading = el('h3',{tabindex:'-1'});
		const hint = el('p',{class:'ocr-hint'});
		const groupHead = el('div',{class:'ocr-tag ocr-head'},el('span',{},'代理分组'),
			el('span',{},'候选节点地区'),el('span',{},'使用情况'),el('span',{},'操作'));
		const groupNote = el('div',{class:'ocr-meta'});
		const audit = el('div',{class:'ocr-audit'});
		const tasks = el('div',{class:'ocr-tasks'});
		const todo = el('p',{class:'ocr-todo'});
		const issueList = el('div',{class:'ocr-diagnosis'});
		const scope = el('small',{},'服务规则集无法静态判断，运行状态以当前连接为准。');
		const test = el('div',{class:'ocr-query'},el('div',{class:'ocr-flex'},
			el('b',{},'域名试算'),query,lookup),el('div',{},'当前草稿 ' ,active),prior,observed,scope);
		const pages = [
			el('fieldset',{},groupHead,groups,groupNote,names,migrationPanel),
			el('fieldset',{},libraryPanel),
			el('div',{},el('fieldset',{},inputs,list,diagnosis),test),
			controls
		];
		for (const f of [pages[0],pages[1],pages[2].firstChild]) f.disabled = !writable;
		controls.append(issueList,todo,tasks,changes);
		pages[3] = el('div',{},audit,controls);
		let step = 0;
		let fromReview = false;
		const previousStep = button('上一步','上一步',()=>go(step-1));
		previousStep.prepend(icon('back'));
		const nextStep = el('button',{type:'button',class:'ocr-primary'});
		nextStep.onclick = ()=>go(fromReview ? 3 : step+1,false,true);
		function setNextLabel() {
			let label = fromReview ? '返回核对' : '下一步';
			if (step===0 && writable && !fromReview && !draft.groups.length) label = '仅用直连和拒绝';
			if (step===0 && (renaming || group.value.trim())) label = (renaming ? '修改分组' : '添加分组')+(fromReview?'并返回':'并继续');
			if (step===2 && (editing || host.value.trim())) label = (editing ? '更新规则' : '添加规则')+(fromReview?'并返回':'并继续');
			nextStep.replaceChildren(label,icon('next'));
			nextStep.setAttribute('aria-label',label==='下一步' ? label+'，'+labels[step+1] : label);
		}
		group.oninput = host.oninput = setNextLabel;
		const title = el('div',{class:'ocr-flex ocr-title'},el('h2',{},'OpenClash 规则管理'),status,themePicker(root));
		const progress = el('nav',{class:'ocr-steps','aria-label':'配置步骤'},...steps);
		const footer = el('div',{class:'ocr-flex ocr-footer'},previousStep,nextStep);
		const captions = [
			'为分组选择节点地区','为服务选择去向','检查域名例外和匹配顺序','确认本次分流配置'
		];

		function go(index, editingReview=false, submitPending=false) {
			if (index===step || index<0 || index>3 || (writable && controls.disabled)) return;
			if (submitPending && step===0 && (renaming || group.value.trim())) {
				names.requestSubmit();
				if (renaming || group.value.trim()) { group.focus(); return; }
			}
			if (submitPending && step===2 && (editing || host.value.trim())) {
				inputs.requestSubmit();
				if (editing || host.value.trim()) return;
			}
			fromReview = editingReview;
			step = index;
			refresh();
			heading.focus({preventScroll:true});
			progress.scrollIntoView({block:'nearest'});
		}

		function showStep(errors,warnings) {
			pages.forEach((p,i)=>{ p.hidden = i!==step; });
			steps.forEach((node,i)=>{
				if (i===step) node.setAttribute('aria-current','step');
				else node.removeAttribute('aria-current');
			});
			const empty = !draft.groups.length;
			const starting = empty && writable && !fromReview && step===0;
			scope.hidden = !draft.sources.length;
			groupHead.hidden = empty;
			groupNote.textContent = empty ? '尚无代理分组' : '';
			nameSubmit.classList.toggle('ocr-primary',starting);
			heading.textContent = step===0 && empty ? '创建第一个代理分组' : captions[step];
			hint.textContent = [
				empty ? '例如，「游戏」组使用香港节点。直连和拒绝无需分组。' :
					'每组只使用所选地区的候选节点。「全部」不限地区。',
				'未启用的服务保留原有分流。也可以只在下一步添加域名规则。',
				'域名规则优先于服务规则。自上而下匹配，第一条命中生效。',
				'保存草稿不会重启服务。应用覆写前还需确认差异。'
			][step];
			heading.setAttribute('aria-label','第 '+(step+1)+' 步，共 4 步。'+heading.textContent);
			previousStep.hidden = !step || fromReview;
			nextStep.hidden = step===3;
			nextStep.classList.toggle('ocr-primary',!starting);
			setNextLabel();
			if (step!==3) return;
			audit.replaceChildren();
			const rows = [
				draft.groups.map((g,i)=>g+' 使用'+regions[draft.regions[i]]),
				draft.sources.map(s=>(library.items.find(item=>item.id===s.id)?.name || s.id)+' 使用 '+s.target),
				draft.rules.map((r,i)=>(i+1)+'. '+(r.enabled?'':'已停用 ')+r.domain+
					(r.type==='DOMAIN-SUFFIX'?' 及子域名':'')+' 使用 '+r.target)
			];
			const sections = ['代理分组','服务去向','域名规则'];
			rows.forEach((entries,i)=>{
				const edit = button(writable?'修改':'查看',(writable?'修改':'查看')+sections[i],()=>go(i,true));
				edit.prepend(icon('edit'));
				const body = el('div',{},...entries.map(text=>el('div',{},text)));
				if (!entries.length) body.textContent = ['仅直连和拒绝','未选择服务','无域名例外'][i];
				if (i===1 && draft.daily) body.append(el('small',{},'每日 04:20 自动同步'));
				audit.append(el('div',{class:'ocr-section'},el('b',{},sections[i]),body,edit));
			});
			issueList.replaceChildren(...errors.concat(warnings).map(text=>el('div',{},text)));
			if (errors.length) issueList.append(button('检查失效引用','检查失效引用',()=>go(2,true)));
			updateActions();
		}

		function updateActions() {
			const missing = draft.sources.filter(s=>!(library.report || {})[s.id]?.last_success);
			const failed = missing.filter(s=>library.report?.[s.id]?.state==='error');
			const dirty = JSON.stringify(draft)!==JSON.stringify(before);
			const idle = !raw && !dirty;
			const blocked = diagnose(draft,library.items).errors.length;
			const confirming = !!changes.childElementCount;
			const primary = dirty ? save : missing.length ? sync : review;
			tasks.replaceChildren();
			const pending = renaming || group.value.trim() ? '设置分组' : editing || host.value.trim() ? '检查分流' : '';
			if (pending) {
				todo.hidden = false;
				todo.textContent = pending+'有未提交的内容。';
				tasks.append(button('返回'+pending,'返回'+pending,()=>go(labels.indexOf(pending),true)));
				return;
			}
			todo.textContent = !writable ? '当前账户仅可查看' : blocked ? '请先修复上方失效的引用' :
				idle ? '尚无配置，请先添加服务或域名规则' : dirty ? '更改尚未保存' :
				failed.length ? failed.length+' 个服务同步失败，请检查网络或修改服务去向' :
				missing.length ? missing.length+' 个服务待首次同步' : '草稿已保存，请核对覆写差异';
			todo.hidden = confirming;
			if (blocked || idle || confirming || !writable) return;
			primary.classList.add('ocr-primary');
			if (primary===review && draft.sources.length) {
				sync.classList.remove('ocr-primary');
				tasks.append(sync);
			}
			tasks.append(primary);
		}

		const css = el('style',{},`
.ocr .ocr-diff { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr)); gap:12px; }
.ocr .ocr-diff pre { white-space:pre-wrap; overflow-wrap:anywhere; }
.ocr .ocr-changes button { margin-right:8px; }
.ocr .ocr-library { margin-top:20px; border-block:1px solid var(--line); padding:12px 0; }
.ocr .ocr-state { grid-column:1/-1; }
.ocr .ocr-library>.ocr-flex { margin-top:10px; }
.ocr textarea { width:100%; margin-top:10px; }
.ocr .ocr-import { overflow-wrap:anywhere; }
.ocr .ocr-import label { display:inline-block; margin:4px 8px 4px 0; max-width:100%; }
.ocr .ocr-tag select { flex:auto; width:auto; }
.ocr summary { cursor:pointer; font-weight:600; }
.ocr .ocr-library>input { margin:12px 0 4px; width:100%; }
.ocr .ocr-sources { max-height:340px; overflow:auto; }
.ocr .ocr-source { display:grid; grid-template-columns:minmax(0,1fr) minmax(128px,35%); gap:10px; align-items:center; padding:8px 0; border-bottom:1px solid var(--line); overflow-wrap:anywhere; }
.ocr {
 --ocr-base:#fff; --ocr-shade:#f5f5f5; --ocr-ink:#404040; --ocr-edge:#ccc; --ocr-blue:#1564c0;
 --bg:var(--ocr-base); --soft:var(--ocr-shade); --fg:var(--ocr-ink); --line:var(--ocr-edge); --accent:var(--ocr-blue);
 --on:var(--ocr-base); color-scheme:light; color:var(--fg); background:var(--bg);
 font:inherit; line-height:1.55; padding:16px; text-shadow:none;
}
.ocr[data-theme=dark], :root[data-darkmode="true"] .ocr[data-theme=auto] {
 --ocr-base:#222; --ocr-shade:#2c2c2c; --ocr-ink:#e2e2e2; --ocr-edge:#595959; --ocr-blue:#60b6d7; color-scheme:dark;
}
@media(prefers-color-scheme:dark) {
 :root:not([data-darkmode]) .ocr[data-theme=auto] {
  --ocr-base:#222; --ocr-shade:#2c2c2c; --ocr-ink:#e2e2e2; --ocr-edge:#595959; --ocr-blue:#60b6d7; color-scheme:dark;
 }
}
.ocr[data-theme=auto] {
 --bg:var(--background-color-high,var(--ocr-base)); --soft:var(--background-color-low,var(--ocr-shade));
 --fg:var(--text-color-high,var(--ocr-ink)); --line:var(--border-color-high,var(--ocr-edge));
 --accent:var(--primary-color-high,var(--ocr-blue)); --on:var(--on-primary-color,var(--bg));
}
.ocr a { color:var(--accent); }
.ocr h3,.ocr label,.ocr fieldset,.ocr small,.ocr code,.ocr pre,.ocr summary,.ocr select option { color:inherit; text-shadow:none; }
.ocr select option,.ocr code,.ocr pre { color:var(--fg); background-color:var(--bg); }
.ocr :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.ocr input::placeholder,.ocr textarea::placeholder { color:var(--fg); opacity:.75; }
.ocr .ocr-theme { display:flex; gap:2px; background:var(--soft); border:1px solid var(--line); padding:3px; border-radius:6px; }
.ocr .ocr-theme button { min-height:32px; font-size:13px; border:0; padding:4px 10px; }
.ocr .ocr-theme button[aria-pressed=true] { background:var(--bg); color:var(--accent); box-shadow:0 0 0 1px var(--line); font-weight:600; }
.ocr .ocr-title .ocr-theme button:not([aria-pressed=true]) { color:var(--fg); }
.ocr * { box-sizing:border-box; min-width:0; }
.ocr fieldset { margin:0; border:0; padding:0; }
.ocr h2 { font-size:20px; font-weight:600; margin:0 auto 0 0; color:inherit; }
.ocr h3 { font-size:15px; font-weight:600; margin:20px 0 10px; }
.ocr .ocr-flex,.ocr .ocr-tools { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin:0; }
.ocr button,.ocr input[type=text],.ocr select,.ocr textarea { text-shadow:none; box-shadow:none; background:var(--bg); color:inherit; border:1px solid var(--line); border-radius:5px; padding:6px 10px; font:inherit; min-height:36px; max-width:100%; }
.ocr input[type=text] { flex:1 1 180px; }
.ocr select { flex:0 1 160px; }
.ocr button { cursor:pointer; }
.ocr button:enabled:hover { background:var(--soft); box-shadow:inset 0 0 0 1px var(--line); }
.ocr .ocr-primary { background:var(--accent); color:var(--on); border-color:var(--accent); }
.ocr .ocr-primary:enabled:hover { background:var(--accent); filter:brightness(.93); }
.ocr button:disabled { opacity:.5; cursor:default; }
.ocr [role=status] { flex:1; text-align:right; overflow-wrap:anywhere; }
.ocr .ocr-row { display:grid; align-items:center; gap:10px; padding:10px 0; border-bottom:1px solid var(--line); grid-template-columns:55px 132px 2fr 1fr auto; overflow-wrap:anywhere; }
.ocr .ocr-tools { gap:4px; }
.ocr .ocr-tools button { padding:4px 8px; min-width:32px; }
.ocr .ocr-off { opacity:.65; }
.ocr .ocr-list { margin-top:14px; border-top:1px solid var(--line); }
.ocr .ocr-query { margin-top:20px; padding:14px; background:var(--soft); border-left:3px solid var(--accent); overflow-wrap:anywhere; }
.ocr .ocr-query strong { flex:1; }
.ocr .ocr-diagnosis { overflow-wrap:anywhere; margin-block:10px; }
.ocr .ocr-observed:not(:empty) { flex-basis:100%; }
.ocr .ocr-observed:empty { display:none; }
.ocr input[type=checkbox] { accent-color:var(--accent); }
@media(max-width:760px) {
 .ocr .ocr-row { grid-template-columns:48px 1fr auto; }
 .ocr .ocr-row b { grid-area:2/1/3/4; }
 .ocr .ocr-tools { grid-area:3/1/4/4; }
 .ocr .ocr-query>* { flex:1 1 100% !important; }
 .ocr .ocr-flex select { flex:1 1 100%; }
 .ocr h2 { flex-basis:100%; }
}
.ocr [hidden] { display:none!important; }
.ocr button { display:inline-flex; align-items:center; justify-content:center; gap:7px; }
.ocr svg { width:16px; height:16px; stroke:currentColor; stroke-width:2; fill:none; stroke-linecap:round; stroke-linejoin:round; flex:none; }
.ocr h3[tabindex] { font-size:19px; font-weight:650; margin:22px 0 4px; outline:none; }
.ocr .ocr-title { margin-bottom:20px; }
.ocr .ocr-section button { border:none; color:var(--accent); }
.ocr .ocr-steps { list-style:none; display:grid; grid-template-columns:repeat(4,1fr); gap:6px; margin:0; padding:0; }
.ocr .ocr-steps button { display:flex; justify-content:start; align-items:center; gap:10px; margin:0; padding:10px 6px; border:0; border-bottom:3px solid var(--line); border-radius:0; }
.ocr .ocr-steps button:enabled:hover { background:var(--soft); border-color:var(--accent); box-shadow:none; }
.ocr .ocr-steps span { display:inline-grid; place-items:center; border:1px solid var(--line); width:26px; height:26px; border-radius:50%; font-size:13px; }
.ocr .ocr-steps button[aria-current] { font-weight:700; color:var(--accent); border-color:var(--accent); }
.ocr .ocr-steps button[aria-current] span { color:var(--on); background:var(--accent); }
.ocr .ocr-hint,.ocr .ocr-meta,.ocr [role=status],.ocr .ocr-todo { opacity:.82; font-size:14px; }
.ocr .ocr-hint { margin:4px 0 20px; }
.ocr .ocr-tag { display:grid; grid-template-columns:minmax(130px,1fr) minmax(130px,1fr) minmax(100px,1fr) 82px; align-items:center; gap:16px; padding:9px 12px; border-bottom:1px solid var(--line); overflow-wrap:anywhere; }
.ocr .ocr-tag select { width:100%; max-width:220px; }
.ocr .ocr-tag .ocr-tools { justify-content:end; }
.ocr .ocr-head { font-size:13px; background:var(--soft); }
.ocr .ocr-head span:last-child { text-align:center; }
.ocr form.ocr-flex { align-items:end; gap:12px; margin:18px 0; }
.ocr form label { display:grid; gap:4px; flex:1 1 135px; font-size:13px; }
.ocr form input,.ocr form select { width:100%; }
.ocr form label:has(input) { flex:2 1 240px; }
.ocr .ocr-daily { display:block; margin-top:14px; }
.ocr .ocr-library .ocr-sources { margin-top:12px; }
.ocr .ocr-library .ocr-sources .ocr-source select { width:100%; }
.ocr .ocr-tag .ocr-tools button { border:none; }
.ocr .ocr-source summary { padding:4px 0; }
.ocr .ocr-query { display:grid; gap:8px; }
.ocr .ocr-query>span:empty { display:none; }
.ocr .ocr-audit { border-top:1px solid var(--line); }
.ocr .ocr-section { display:grid; grid-template-columns:140px 1fr auto; align-items:baseline; gap:12px; border-bottom:1px solid var(--line); padding:12px 0; overflow-wrap:anywhere; }
.ocr .ocr-section>div { display:grid; gap:4px; }
.ocr .ocr-footer { margin-top:20px; }
.ocr .ocr-footer button:last-child { margin-left:auto; }
.ocr .ocr-footer button,.ocr .ocr-tasks button { min-height:42px; padding-inline:18px; }
.ocr .ocr-tasks { display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap; }
.ocr .ocr-todo { text-align:right; }
.ocr .ocr-diagnosis:not(:empty) { padding:10px 12px; background:rgba(224,157,28,.1); border-left:3px solid #c18b2a; }
.ocr .ocr-state { overflow-wrap:anywhere; }
@media(max-width:620px) {
 .ocr { padding:10px; }
 .ocr .ocr-theme { margin-left:auto; }
 .ocr .ocr-theme button { min-height:36px; padding:5px 7px; }
 .ocr .ocr-steps button { padding-inline:0; flex-direction:column; gap:6px; font-size:13px; text-align:center; }
 .ocr .ocr-head { display:none; }
 .ocr .ocr-groups { border-top:1px solid var(--line); }
 .ocr .ocr-tag { grid-template-columns:1fr 96px 76px; gap:4px 8px; padding:10px 0; }
 .ocr .ocr-tag .ocr-meta { grid-area:2/1; font-size:12px; }
 .ocr .ocr-tag select,.ocr .ocr-tag .ocr-tools { grid-row:1/3; }
 .ocr .ocr-tag select { grid-column:2; }
 .ocr .ocr-tag .ocr-tools { grid-column:3; }
 .ocr .ocr-section { grid-template-columns:1fr auto; gap:4px; }
 .ocr .ocr-section>div { grid-area:2/1/3/3; }
 .ocr form.ocr-flex { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
 .ocr form label:has(input) { grid-column:1/-1; grid-row:1; }
 .ocr .ocr-footer button { padding-inline:10px; }
 .ocr .ocr-tools button { min-height:38px; min-width:34px; }
 .ocr .ocr-row span { text-align:right; }
 .ocr .ocr-title { margin-bottom:8px; }
 .ocr .ocr-title [role=status] { flex:1 0 auto; text-align:left; }
}
`);
		refresh();
		root.append(css,title,progress,heading,hint,...pages,footer);
		return root;
	}
});
