'use strict';
'require view';
'require rpc';

const config = 'openclash_rules';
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
		!builtins.includes(s) && !/[,\x00-\x1f\x7f]/.test(s);
}

function domain(s) {
	if (typeof s !== 'string' || /[^a-zA-Z0-9.-]/.test(s)) return '';
	const name = s.toLowerCase().replace(/\.$/, '');
	return name.length <= 253 && !/^[0-9.]+$/.test(name) &&
		name.split('.').every(v => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v)) ? name : '';
}

function parse(data) {
	const d = JSON.parse(data || '{"version":1,"groups":[],"rules":[]}');
	if (d.version !== 1 || !Array.isArray(d.groups) || !Array.isArray(d.rules) ||
		!d.groups.every(validName) || new Set(d.groups).size !== d.groups.length ||
		!d.rules.every(r => kinds.includes(r.type) && domain(r.domain) && domain(r.domain) === r.domain &&
			typeof r.enabled === 'boolean' && (builtins.includes(r.target) || d.groups.includes(r.target))))
		throw new Error('草稿格式无效，已停止编辑。');
	if (d.sources === undefined) d.sources = [];
	if (!Array.isArray(d.sources) || d.sources.some(s => typeof s.id !== 'string' ||
		!builtins.concat(d.groups).includes(s.target)) ||
		new Set(d.sources.map(s=>s.id)).size !== d.sources.length)
		throw new Error('来源配置无效');
	return d;
}

function match(d, host) {
	const i = d.rules.findIndex(r => r.enabled && (r.domain === host ||
		(r.type === 'DOMAIN-SUFFIX' && host.endsWith('.' + r.domain))));
	return i < 0 ? '交回订阅' : '第 ' + (i + 1) + ' 条 · ' + d.rules[i].target;
}

function el(tag, attrs, ...children) {
	const node = document.createElement(tag);
	for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, value);
	node.append(...children);
	return node;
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
		let draft = parse(raw), before = parse(raw), editing = null;
		const writable = !!L.hasViewPermission();
		const status = el('span', {role:'status'}, writable ? '本地草稿' : '只读');
		const groups = el('div', {class:'ocr-groups'});
		const list = el('div', {class:'ocr-list'});
		const search = field('搜索规则源', '搜索服务、来源或格式');
		const sources = el('div', {class:'ocr-sources'});
		const sourceTitle = el('summary');
		const daily = el('input', {type:'checkbox'});
		daily.checked = draft.daily === true;
		daily.onchange = () => { draft.daily = daily.checked; refresh(); };
		const sync = el('button', {type:'button'}, '立即同步');
		const libraryPanel = el('details', {class:'ocr-library'}, sourceTitle,
			el('div',{class:'ocr-flex'},search,el('label',{},daily,' 每日 04:20'),sync),sources);
		function showSources() {
			sourceTitle.textContent = '规则库 · 已选 ' + draft.sources.length + ' / ' + library.items.length;
			sources.replaceChildren();
			const q = search.value.toLowerCase().trim();
			for (const item of library.items) {
				if (![item.name,item.id,item.format,item.license].join(' ').toLowerCase().includes(q)) continue;
				const label = el('summary', {}, item.name);
				const details = el('details', {}, label, el('small', {}, item.license),
					el('div', {}, el('a', {href:item.url, target:'_blank', rel:'noreferrer'}, '原始清单')));
				for (const entry of item.local || []) details.append(el('div',{},'补充 · '+entry));
				for (const entry of item.exclude || []) details.append(el('div',{},'排除 · '+entry));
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
				const row = el('div',{class:'ocr-source'},details,el('code',{},item.format),chooser);
				const result = (library.report || {})[item.id];
				if (result) {
					const state = {pending:'待应用',refreshed:'已刷新',unchanged:'无变化',error:'失败'};
					const last = result.last_success ? new Date(result.last_success*1000).toLocaleString() : '暂无';
					const diff = result.message || (result.count+' 条 · +'+result.added+' / −'+result.removed);
					row.append(el('small',{class:'ocr-state'},state[result.state]+' · '+diff+' · 上次成功 '+last));
				}
				sources.append(row);
			}
			if (!sources.children.length) sources.append(el('p',{},'没有匹配的规则源'));
		}
		search.oninput = showSources;
		const group = field('新分组名称', '新分组名称');
		const host = field('规则域名', '域名，例如 api.example.org');
		const type = select('匹配类型', kinds);
		const target = select('规则去向', builtins);
		const query = field('查询域名', '查询域名');
		const active = el('strong', {'data-result':'', 'aria-live':'polite'});
		const prior = el('span');
		const controls = el('fieldset', {class:'ocr-work'});
		controls.disabled = !writable;
		const save = el('button', {type:'button',class:'ocr-primary'}, '保存草稿');
		const review = el('button', {type:'button'}, '查看应用差异');
		const changes = el('div', {class:'ocr-changes'});
		const submit = el('button', {type:'submit',class:'ocr-primary'}, '添加规则');
		const nameSubmit = el('button', {type:'submit'}, '添加分组');
		let renaming = null;

		function button(text, title, fn, disabled=false) {
			const b = el('button', {type:'button',title,'aria-label':title}, text);
			b.disabled = disabled;
			b.onclick = fn;
			return b;
		}

		function preview() {
			const q = domain(query.value.trim());
			active.textContent = q ? match(draft, q) : query.value ? '域名格式无效' : '待查询';
			prior.textContent = q ? '已保存 · ' + match(before, q) : '';
		}
		query.oninput = preview;

		function cancelEdit() {
			editing = null;
			submit.textContent = '添加规则';
			host.value = '';
			cancel.hidden = true;
		}
		const cancel = button('取消', '取消编辑', cancelEdit);
		cancel.hidden = true;
		function cancelRename() {
			renaming = null;
			group.value = '';
			nameSubmit.textContent = '添加分组';
			resetName.hidden = true;
		}
		const resetName = button('取消', '取消改名', cancelRename);
		resetName.hidden = true;

		function refresh() {
			showSources();
			changes.replaceChildren();
			const previous = target.value;
			target.replaceChildren(...builtins.concat(draft.groups).map(t => el('option',{value:t},t)));
			if (builtins.includes(previous) || draft.groups.includes(previous)) target.value = previous;
			groups.replaceChildren();
			draft.groups.forEach(name => {
				const used = draft.rules.concat(draft.sources).some(r => r.target === name);
				const remove = button('×', '删除分组 ' + name, () => {
					draft.groups.splice(draft.groups.indexOf(name), 1);
					if (renaming === name) cancelRename();
					refresh();
				}, used);
				if (used) remove.title = '有规则引用，无法删除';
				groups.append(el('div', {class:'ocr-tag'},button(name, '改名 ' + name, () => {
					renaming = name;
					nameSubmit.textContent = '确认改名';
					resetName.hidden = false;
					group.value = name;
					group.select();
				}), remove));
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
					button('↑','上移第 '+n+' 条',()=>move(-1),i===0),
					button('↓','下移第 '+n+' 条',()=>move(1),n===draft.rules.length),
					button('编辑','编辑第 '+n+' 条',()=>{
						editing = r;
						type.value = r.type;
						host.value = r.domain;
						target.value = r.target;
						submit.textContent = '更新规则';
						cancel.hidden = false;
						host.focus();
					}),
					button('×','删除第 '+n+' 条',()=>{
						if (editing === r) cancelEdit();
						draft.rules.splice(i,1);
						refresh();
					}));
				list.append(el('div',{class:'ocr-row'+(r.enabled?'':' ocr-off')},
					el('label',{},toggle,' '+n),el('code',{},r.type),el('b',{},r.domain),el('span',{},r.target),actions));
			});
			save.disabled = !writable || JSON.stringify(draft) === JSON.stringify(before);
			review.disabled = !raw || !save.disabled;
			sync.disabled = !writable || !raw || !save.disabled || !draft.sources.length;
			status.textContent = !writable ? '只读' : save.disabled ? '本地草稿' : '尚未保存';
			preview();
		}
		const names = form(() => {
			const name = group.value.trim();
			if (!validName(name) || (draft.groups.includes(name) && name !== renaming)) {
				status.textContent = '分组名重复、保留或无效';
				return;
			}
			const updateSelection = renaming === target.value;
			if (renaming) {
				draft.groups[draft.groups.indexOf(renaming)] = name;
				draft.rules.concat(draft.sources).forEach(r => { if (r.target === renaming) r.target = name; });
			} else draft.groups.push(name);
			cancelRename();
			refresh();
			if (updateSelection) target.value = name;
		}, group, nameSubmit, resetName);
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
		}, type, host, target, submit, cancel);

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
					status.textContent = plan.error || '覆写文件无变化';
					return;
				}
				const summary = (title, policy) => el('section', {}, el('h3',{},title),
					el('pre',{}, '分组 · ' + (policy.groups.join('、') || '无') + '\n' +
						(policy.rules.join('\n') || '无本地规则')));
				const confirm = button('确认应用并重启 OpenClash','确认应用并重启 OpenClash', async () => {
					if (!writable || controls.disabled || !confirm.isConnected) return;
					controls.disabled = true;
					changes.replaceChildren();
					status.textContent = '正在应用';
					try {
						const result = await applyPlan(plan.fingerprint);
						status.textContent = result.error || await follow();
					} catch (_) {
						status.textContent = '状态未确认，请检查服务';
					} finally { controls.disabled = false; }
				});
				changes.append(el('div', {class:'ocr-diff'}, summary('当前覆写', plan.before),
					summary('待应用',plan.after)), el('p',{},'重启会短暂中断连接。'),
					confirm, button('取消','取消应用',()=>changes.replaceChildren()));
			} catch (_) {
				status.textContent = '无法读取部署预览';
			} finally { controls.disabled = !writable; }
		};

		const css = el('style',{},`
.ocr .ocr-diff { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr)); gap:12px; }
.ocr .ocr-diff pre { white-space:pre-wrap; overflow-wrap:anywhere; }
.ocr .ocr-changes button { margin-right:8px; }
.ocr .ocr-library { margin-top:20px; border-block:1px solid var(--line); padding:12px 0; }
.ocr .ocr-state { grid-column:1/-1; }
.ocr .ocr-library>.ocr-flex { margin-top:10px; }
.ocr summary { cursor:pointer; font-weight:600; }
.ocr .ocr-library>input { margin:12px 0 4px; width:100%; }
.ocr .ocr-sources { max-height:340px; overflow:auto; }
.ocr .ocr-source { display:grid; grid-template-columns:minmax(0,1fr) auto minmax(110px,28%); gap:10px; align-items:center; padding:8px 0; border-bottom:1px solid var(--line); overflow-wrap:anywhere; }
@media(max-width:500px) { .ocr .ocr-source { grid-template-columns:1fr 1fr; } .ocr .ocr-source details {grid-column:1/-1;} }
.ocr { --line:rgba(128,140,155,.32); --accent:#087968; font:inherit; line-height:1.55; }
.ocr * { box-sizing:border-box; min-width:0; }
.ocr fieldset { margin:0; border:0; padding:0; }
.ocr h2 { font-size:20px; font-weight:600; margin:0 auto 0 0; color:inherit; }
.ocr h3 { font-size:15px; font-weight:600; margin:20px 0 10px; }
.ocr .ocr-flex,.ocr .ocr-tools,.ocr .ocr-groups,.ocr .ocr-tag { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin:0; }
.ocr .ocr-tags { margin:8px 0; }
.ocr .ocr-groups { margin-top:10px; }
.ocr .ocr-tag { gap:0; border:1px solid var(--line); border-radius:6px; max-width:100%; }
.ocr .ocr-tag button { border:none; overflow-wrap:anywhere; }
.ocr button,.ocr input[type=text],.ocr select { background:transparent; color:inherit; border:1px solid var(--line); border-radius:5px; padding:6px 10px; font:inherit; min-height:36px; max-width:100%; }
.ocr input[type=text] { flex:1 1 180px; }
.ocr select { flex:0 1 160px; }
.ocr button { cursor:pointer; }
.ocr button:enabled:hover { background:rgba(8,121,104,.12); }
.ocr .ocr-primary { background:var(--accent); color:white; border-color:var(--accent); }
.ocr .ocr-primary:enabled:hover { background:#056051; }
.ocr button:disabled { opacity:.5; cursor:default; }
.ocr [role=status] { flex:1; text-align:right; overflow-wrap:anywhere; }
.ocr .ocr-row { display:grid; align-items:center; gap:10px; padding:10px 0; border-bottom:1px solid var(--line); grid-template-columns:55px 132px 2fr 1fr auto; overflow-wrap:anywhere; }
.ocr .ocr-tools { gap:4px; }
.ocr .ocr-tools button { padding:4px 8px; min-width:32px; }
.ocr .ocr-off { opacity:.65; }
.ocr .ocr-list { margin-top:14px; border-top:1px solid var(--line); }
.ocr .ocr-query { margin-top:20px; padding:14px; background:rgba(8,121,104,.07); border-left:3px solid var(--accent); overflow-wrap:anywhere; }
.ocr .ocr-query strong { flex:1; }
.ocr input[type=checkbox] { accent-color:var(--accent); }
@media(max-width:760px) {
 .ocr .ocr-row { grid-template-columns:48px 1fr auto; }
 .ocr .ocr-row b { grid-area:2/1/3/4; }
 .ocr .ocr-tools { grid-area:3/1/4/4; }
 .ocr .ocr-query>* { flex:1 1 100% !important; }
 .ocr .ocr-flex select { flex:1 1 100%; }
 .ocr h2 { flex-basis:100%; }
}
`);
		controls.append(el('div',{class:'ocr-flex'},el('h2',{},'OpenClash 规则管理'),status,save,review),
			el('h3',{},'策略分组'), names,groups,libraryPanel,el('h3',{},'分流规则'),inputs,list,changes);
		refresh();
		return el('div',{class:'ocr'},css,controls,el('div',{class:'ocr-flex ocr-query'},
			el('b',{},'域名预览'),query,active,prior));
	}
});
