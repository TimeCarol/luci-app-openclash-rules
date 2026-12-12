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
			if (next.groups.includes(g.name)) notes.push('复用插件分组 · '+g.name);
			else { next.groups.push(g.name); next.regions.push('ALL'); }
			if (Object.keys(g).length > 2) notes.push('旧节点和筛选条件未迁移 · '+g.name);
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
		o.textContent = regions[o.value]+(counts ? ' · '+counts[o.value] : '');
	menu.value = value;
	return menu;
}

function covers(r, host) {
	return r.domain === host || (r.type === 'DOMAIN-SUFFIX' && host.endsWith('.'+r.domain));
}

function match(d, host) {
	const hits = [];
	d.rules.forEach((r,i)=>{
		if (r.enabled && covers(r,host)) hits.push('第 '+(i+1)+' 条 · '+r.target);
	});
	return hits.length ? hits.join(' → ') : d.sources.length ? '待核对规则集' : '交回订阅';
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
	if (d.sources.length) warnings.push('规则集内容无法静态判断，请核对运行状态');
	return {errors,warnings};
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
		let draft = parse(raw,true), before = parse(raw,true), editing = null;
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
				const loaded = Number.isInteger(result.loaded) ? '已加载 '+result.loaded+' 条 · ' : '';
				observed.textContent = loaded+(result.state==='observed' ?
					'观测出口 · '+result.targets.join('、') : states[result.state] || result.error || '接口不可用');
			} catch (_) { if (request === id) observed.textContent = '接口不可用'; }
		});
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
			request++;
			observed.textContent = '';
			const q = domain(query.value.trim());
			lookup.disabled = !q;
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
			const lines = policy.groups.map((g,i)=>g+' · '+regions[policy.regions?.[i] || 'ALL']);
			const rules = policy.rules.map((r,i)=>(i+1)+'. '+(typeof r === 'string' ? r :
				(r.enabled?'':'停用 ')+[r.type,r.domain,r.target].join(',')));
			const bindings = (policy.sources||[]).map(s=>s.id+' → '+s.target);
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
				check.append(el('p',{},notes.join(' · ')));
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
				const used = draft.rules.concat(draft.sources).some(r => r.target === name);
				const remove = button('×', '删除分组 ' + name, () => {
					draft.regions.splice(index,1);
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
				}), area, remove));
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
			} else { draft.groups.push(name); draft.regions.push('ALL'); }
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
.ocr textarea { width:100%; margin-top:10px; }
.ocr .ocr-import { overflow-wrap:anywhere; }
.ocr .ocr-import label { display:inline-block; margin:4px 8px 4px 0; max-width:100%; }
.ocr .ocr-tag select { flex:auto; width:auto; }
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
`);
		controls.append(el('div',{class:'ocr-flex'},el('h2',{},'OpenClash 规则管理'),status,save,review),
			el('h3',{},'策略分组'), names,groups,libraryPanel,migrationPanel,el('h3',{},'分流规则'),inputs,list,diagnosis,changes);
		refresh();
		return el('div',{class:'ocr'},css,controls,el('div',{class:'ocr-flex ocr-query'},
			el('b',{},'本地预测'),query,active,prior,lookup,observed));
	}
});
