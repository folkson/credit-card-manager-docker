'use strict';
/* 资产模块 API 冒烟测试：起真实 server，走 HTTP 全链路验证 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-assets-'));
process.env.DATA_DIR = DATA;

// 预置脏数据（服务器启动前写入；server 有内存缓存，启动后改文件不可见）：
// - vouchers 含未知 type「movie」（旧版遗留类型，模拟手改/旧数据文件）
// - knowledge 缺 useLog/history/quota 数组字段
fs.writeFileSync(path.join(DATA, 'vouchers.json'), JSON.stringify([
  { id: 'dirty-vou', brand: '脏数据商家', name: '未知类型券', type: 'movie', totalUses: 2, usedUses: 0, balance: 0, createdAt: '2026-01-01T00:00:00.000Z' },
]));
fs.writeFileSync(path.join(DATA, 'knowledge.json'), JSON.stringify([
  { id: 'dirty-kg', title: '缺数组字段资源', uses: 0, price: 0, createdAt: '2026-01-01T00:00:00.000Z' },
]));

const server = require(ROOT + '/server/index.js');
const U = require(ROOT + '/server/util');

const PORT = parseInt(process.env.PORT || '3000', 10);
let BASE = '';
let pass = 0, fail = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { fail++; failures.push(name + (detail ? ' :: ' + detail : '')); console.log('FAIL  ' + name + (detail ? ' :: ' + detail : '')); }
}

async function api(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null;
  try { j = await res.json(); } catch (e) { /* ignore */ }
  return { status: res.status, body: j };
}

async function main() {
  // index.js 顶层即 listen，等待端口就绪即可
  await new Promise((r) => setTimeout(r, 600));
  BASE = 'http://127.0.0.1:' + PORT;

  // 回环访问默认放行（未设 AUTH_TOKEN），token 留空
  const cfgRes = await api('GET', '/api/auth/status');
  check('服务已启动且回环可访问', cfgRes.status === 200 && cfgRes.body.authorized === true, JSON.stringify(cfgRes.body));
  const token = '';

  // ---------- 会员卡 ----------
  console.log('\n== memberships ==');
  let r = await api('POST', '/api/memberships', { name: '腾讯视频VIP', category: 'video', mode: 'amount', balance: 100, expiry: U.todayStr() }, token);
  check('创建会员卡(金额模式,今天到期)', r.status === 201 && r.body.balance === 100, JSON.stringify(r.body).slice(0, 120));
  const memId = r.body.id;
  r = await api('POST', '/api/memberships', { name: '健身房年卡', category: 'fitness', mode: 'count', totalUses: 20 }, token);
  check('创建会员卡(次数模式)', r.status === 201 && r.body.totalUses === 20, JSON.stringify(r.body).slice(0, 120));
  const memCntId = r.body.id;
  r = await api('POST', '/api/memberships/' + memId + '/txn', { kind: 'consume', amount: 30 }, token);
  check('会员卡消费30 → 余额70', r.status === 201 && r.body.balance === 70, JSON.stringify(r.body));
  r = await api('POST', '/api/memberships/' + memId + '/txn', { kind: 'consume', amount: 9999 }, token);
  check('超额消费被拒(余额不足)', r.status === 400, 'status=' + r.status);
  r = await api('POST', '/api/memberships/' + memCntId + '/txn', { kind: 'use' }, token);
  check('按次使用 → usedUses=1', r.status === 201 && r.body.usedUses === 1, JSON.stringify(r.body));
  r = await api('POST', '/api/memberships/' + memCntId + '/txn', { kind: 'undo' }, token);
  check('回退 → usedUses=0', r.status === 201 && r.body.usedUses === 0, JSON.stringify(r.body));
  r = await api('PUT', '/api/memberships/' + memId, { note: '家庭共享' }, token);
  check('编辑会员卡保留流水与到期日', r.status === 200 && r.body.expiry === U.todayStr() && (r.body.transactions || []).length === 1, JSON.stringify(r.body).slice(0, 150));

  // ---------- 卡/票 ----------
  console.log('\n== vouchers ==');
  await api('POST', '/api/voucherbrands', { name: '星巴克', note: '咖啡券常用商家' }, token);
  r = await api('POST', '/api/voucherbrands', { name: '星巴克' }, token);
  check('商家同名查重', r.status === 400, 'status=' + r.status);
  r = await api('POST', '/api/vouchers', { brand: '星巴克', name: '咖啡买一送一', type: 'coupon', totalUses: 3, expiry: '2027-01-01' }, token);
  check('创建优惠券', r.status === 201 && r.body.mode === 'count', JSON.stringify(r.body).slice(0, 120));
  const vouCoupon = r.body.id;
  r = await api('POST', '/api/vouchers', { brand: '瑞幸', name: '100元储值卡', type: 'storedcard', balance: 100 }, token);
  check('创建储值卡券', r.status === 201 && r.body.mode === 'amount' && r.body.balance === 100, JSON.stringify(r.body).slice(0, 120));
  const vouCard = r.body.id;
  r = await api('POST', '/api/vouchers', { brand: '麦当劳', name: '满50减10', type: 'fullred', threshold: 50, discount: 10, totalUses: 1 }, token);
  check('创建满减券', r.status === 201 && r.body.threshold === 50 && r.body.discount === 10, JSON.stringify(r.body).slice(0, 120));
  const vouFull = r.body.id;
  r = await api('POST', '/api/vouchers/' + vouCoupon + '/use', {}, token);
  check('核销优惠券 → usedUses=1', r.status === 201 && r.body.usedUses === 1, JSON.stringify(r.body));
  r = await api('POST', '/api/vouchers/' + vouCoupon + '/use', { undo: true }, token);
  check('回退核销 → usedUses=0', r.status === 201 && r.body.usedUses === 0, JSON.stringify(r.body));
  r = await api('POST', '/api/vouchers/' + vouCard + '/topup', { kind: 'topup', amount: 50 }, token);
  check('储值券充值50 → 余额150', r.status === 201 && r.body.balance === 150, JSON.stringify(r.body));
  r = await api('POST', '/api/vouchers/' + vouCard + '/topup', { kind: 'consume', amount: 35 }, token);
  check('储值券金额核销35 → 余额115', r.status === 201 && r.body.balance === 115, JSON.stringify(r.body));
  r = await api('POST', '/api/vouchers/' + vouCard + '/topup', { kind: 'consume', amount: 999 }, token);
  check('储值券超额被拒', r.status === 400, 'status=' + r.status);
  r = await api('POST', '/api/vouchers/' + vouFull + '/use', { amount: 60 }, token);
  check('满减券核销(满50门槛，单笔60)', r.status === 201 && r.body.usedUses === 1, JSON.stringify(r.body).slice(0, 120));
  r = await api('POST', '/api/vouchers/' + vouFull + '/use', { undo: true }, token);
  check('满减券撤销核销', r.status === 201 && r.body.usedUses === 0, JSON.stringify(r.body).slice(0, 120));
  r = await api('POST', '/api/vouchers/' + vouFull + '/use', { amount: 30 }, token);
  check('满减券未达门槛被拒', r.status === 400, 'status=' + r.status);

  // ---------- 商家 ----------
  r = await api('GET', '/api/voucherbrands', undefined, token);
  check('商家列表含星巴克', r.status === 200 && r.body.some((x) => x.name === '星巴克'), JSON.stringify(r.body).slice(0, 120));

  // ---------- 知识库 ----------
  console.log('\n== knowledge ==');
  r = await api('POST', '/api/knowledge', { title: '极客时间年度会员', platform: '极客时间', resourceType: 'membership', category: 'subscription', cycle: 'yearly', price: 299, purchaseDate: '2026-01-15', expiry: '2027-01-15', quota: { countMax: 0, download: 10, call: 5 }, tags: '技术、架构' }, token);
  check('创建知识库资源', r.status === 201 && r.body.price === 299, JSON.stringify(r.body).slice(0, 150));
  const kgId = r.body.id;
  check('知识库 tags 字符串切数组', JSON.stringify(r.body.tags) === '["技术","架构"]', JSON.stringify(r.body.tags));
  r = await api('POST', '/api/knowledge/' + kgId + '/use', { note: '学习第一课' }, token);
  check('使用+1 → uses=1', r.status === 201 && r.body.uses === 1, JSON.stringify(r.body));
  r = await api('POST', '/api/knowledge/' + kgId + '/use', { undo: true }, token);
  check('使用回退 → uses=0', r.status === 201 && r.body.uses === 0, JSON.stringify(r.body));
  r = await api('POST', '/api/knowledge/' + kgId + '/use', { quotaKey: 'download' }, token);
  check('扣下载配额请求成功', r.status === 201, JSON.stringify(r.body));
  r = await api('GET', '/api/knowledge', undefined, token);
  const kgAfter = r.body.find((x) => x.id === kgId);
  check('下载配额 10→9', kgAfter && kgAfter.quota.download === 9, JSON.stringify(kgAfter && kgAfter.quota));
  r = await api('POST', '/api/knowledge/' + kgId + '/history', { type: 'renew', amount: 299, note: '续费一年', date: '2027-01-10' }, token);
  check('续费流水', r.status === 201 && r.body.history.amount === 299, JSON.stringify(r.body).slice(0, 120));

  // ---------- 聚合统计 / 动态流 / 到期 ----------
  console.log('\n== stats/feed/expiring ==');
  r = await api('GET', '/api/assets/stats', undefined, token);
  check('stats: membership.balance=70', r.status === 200 && r.body.membership.balance === 70, JSON.stringify(r.body).slice(0, 200));
  check('stats: knowledge.totalSpend=299', r.body.knowledge && r.body.knowledge.totalSpend === 299, JSON.stringify(r.body.knowledge));
  r = await api('GET', '/api/assets/feed?limit=50', undefined, token);
  check('feed 合并多源', r.status === 200 && Array.isArray(r.body) && r.body.length >= 5, 'len=' + (r.body || []).length);
  const kinds = new Set((r.body || []).map((x) => x.kind));
  check('feed 含 membership/voucher/knowledge 三源', kinds.has('membership') && kinds.has('voucher') && kinds.has('knowledge'), JSON.stringify([...kinds]));
  r = await api('GET', '/api/assets/expiring?days=365', undefined, token);
  check('expiring 扫描到临期项', r.status === 200 && Array.isArray(r.body) && r.body.length >= 1, JSON.stringify(r.body).slice(0, 200));
  const expKinds = new Set((r.body || []).map((x) => x.kind));
  // 会员卡今天到期、券 2027、知识库 2027 → 三类都应出现在窗口内
  check('expiring 含三类资产', expKinds.has('membership') && expKinds.has('voucher') && expKinds.has('knowledge'), JSON.stringify([...expKinds]));

  // ---------- 备份导出 v2 ----------
  console.log('\n== backup export v2 ==');
  r = await fetch(BASE + '/api/mycards/export', { headers: token ? { Authorization: 'Bearer ' + token } : {} });
  const backupText = await r.text();
  let backup = null;
  try { backup = JSON.parse(backupText); } catch (e) { /* ignore */ }
  check('备份 schema=guanka-backup', r.status === 200 && backup && backup.schema === 'guanka-backup', backupText.slice(0, 120));
  check('备份 version=2', backup && backup.version === 2, 'version=' + (backup && backup.version));
  check('备份含四类资产', !!(backup && backup.memberships && backup.vouchers && backup.voucherBrands && backup.knowledge), Object.keys(backup || {}).join(','));

  // ---------- 备份导入 v2（merge 幂等）----------
  console.log('\n== backup import v2 ==');
  r = await api('POST', '/api/mycards/import', { mode: 'merge', data: backup }, token);
  check('merge 导入：全量幂等跳过', r.status === 200 && r.body.importedCards === 0 && r.body.memberships === 0 && r.body.vouchers === 0 && r.body.knowledge === 0,
    JSON.stringify(r.body).slice(0, 200));
  r = await api('POST', '/api/mycards/import', { mode: 'replace', data: backup }, token);
  check('replace 导入：资产恢复', r.status === 200 && r.body.memberships >= 1 && r.body.vouchers >= 1 && r.body.knowledge >= 1,
    JSON.stringify(r.body).slice(0, 200));
  r = await api('GET', '/api/memberships', undefined, token);
  check('replace 后会员卡余额正确', r.status === 200 && r.body.length >= 1 && r.body.some((m) => m.name === '腾讯视频VIP' && m.balance === 70), JSON.stringify(r.body).slice(0, 150));

  // ---------- 脏数据容错（预置在启动前的数据文件里，见文件头部） ----------
  console.log('\n== dirty data tolerance ==');
  r = await api('GET', '/api/vouchers', undefined, token);
  const dirty = (r.body || []).find((x) => x.id === 'dirty-vou');
  check('脏 type 不炸列表接口', r.status === 200 && !!dirty, 'status=' + r.status);
  check('脏 type 回退优惠券标签', dirty && dirty.typeLabel === '优惠券', 'typeLabel=' + (dirty && dirty.typeLabel));
  r = await api('POST', '/api/knowledge/dirty-kg/use', {}, token);
  check('缺 useLog 数组时核销不 500', r.status === 201 && r.body.uses === 1, JSON.stringify(r.body).slice(0, 100));
  r = await api('POST', '/api/knowledge/dirty-kg/history', { type: 'renew', amount: 10 }, token);
  check('缺 history 数组时流水不 500', r.status === 201, JSON.stringify(r.body).slice(0, 100));
  r = await api('GET', '/api/knowledge', undefined, token);
  const dk = (r.body || []).find((x) => x.id === 'dirty-kg');
  check('兜底数组已写入', dk && Array.isArray(dk.useLog) && dk.useLog.length === 1 && Array.isArray(dk.history) && dk.history.length === 1, JSON.stringify(dk && { u: dk.useLog && dk.useLog.length, h: dk.history && dk.history.length }));

  // ---------- 归档（v1.3.0）----------
  console.log('\n== archived ==');
  // 三类资产各造一条带到期日的记录，验证归档四层过滤：列表分流/写防护/统计过滤/提醒扫描
  r = await api('POST', '/api/memberships', { name: '归档测试会员', category: 'video', mode: 'amount', balance: 500, expiry: U.todayStr() }, token);
  const archMem = r.body.id;
  r = await api('POST', '/api/vouchers', { brand: '归档测试商家', name: '归档测试券', type: 'coupon', totalUses: 3, expiry: U.todayStr() }, token);
  const archVou = r.body.id;
  r = await api('POST', '/api/knowledge', { title: '归档测试资源', platform: '测试平台', resourceType: 'membership', category: 'subscription', cycle: 'yearly', price: 199, expiry: U.todayStr() }, token);
  const archKg = r.body.id;

  // 归档前基线：stats 与 expiring 都能看到
  r = await api('GET', '/api/assets/stats', undefined, token);
  check('归档前 stats 可见', r.body.membership.balance >= 570, 'balance=' + r.body.membership.balance);
  r = await api('GET', '/api/assets/expiring?days=365', undefined, token);
  check('归档前 expiring 含归档测试项', (r.body || []).some((x) => x.id === archMem), 'len=' + (r.body || []).length);

  // 1. 幂等归档
  r = await api('POST', '/api/memberships/' + archMem + '/archive', {}, token);
  check('会员卡归档成功', r.status === 200 && r.body.archived === true && !!r.body.archivedAt, JSON.stringify(r.body).slice(0, 120));
  const memArchAt = r.body.archivedAt;
  r = await api('POST', '/api/memberships/' + archMem + '/archive', {}, token);
  check('重复归档幂等（不重复写盘）', r.status === 200 && r.body.archivedAt === memArchAt, 'archivedAt=' + r.body.archivedAt);
  r = await api('POST', '/api/vouchers/' + archVou + '/archive', {}, token);
  check('券归档成功', r.status === 200 && r.body.archived === true, JSON.stringify(r.body).slice(0, 120));
  r = await api('POST', '/api/knowledge/' + archKg + '/archive', {}, token);
  check('知识库归档成功', r.status === 200 && r.body.archived === true, JSON.stringify(r.body).slice(0, 120));

  // 2. 列表分流
  r = await api('GET', '/api/memberships?archived=1', undefined, token);
  check('memberships?archived=1 只返回已归档', (r.body || []).length === 1 && r.body[0].id === archMem, 'len=' + (r.body || []).length);
  r = await api('GET', '/api/memberships', undefined, token);
  check('默认列表不含归档', !(r.body || []).some((x) => x.id === archMem), 'len=' + (r.body).length);
  r = await api('GET', '/api/knowledge?archived=1', undefined, token);
  check('knowledge?archived=1 只返回已归档', (r.body || []).length === 1 && r.body[0].id === archKg, 'len=' + (r.body || []).length);

  // 3. 写端点防护：五类写操作全被拦
  r = await api('POST', '/api/memberships/' + archMem + '/txn', { kind: 'consume', amount: 10 }, token);
  check('归档会员卡 txn 被拦', r.status === 400 && /归档/.test(r.body.error || ''), 'status=' + r.status + ' err=' + (r.body && r.body.error));
  r = await api('POST', '/api/vouchers/' + archVou + '/use', {}, token);
  check('归档券核销被拦', r.status === 400 && /归档/.test(r.body.error || ''), 'status=' + r.status);
  r = await api('POST', '/api/vouchers/' + archVou + '/topup', { kind: 'topup', amount: 10 }, token);
  check('归档券充值被拦', r.status === 400 && /归档/.test(r.body.error || ''), 'status=' + r.status);
  r = await api('POST', '/api/knowledge/' + archKg + '/use', {}, token);
  check('归档资源 use 被拦', r.status === 400 && /归档/.test(r.body.error || ''), 'status=' + r.runNo && r.status);
  r = await api('POST', '/api/knowledge/' + archKg + '/history', { type: 'renew', amount: 99 }, token);
  check('归档资源 history 被检查', r.status === 400, 'status=' + r.status);

  // 3.5 PUT 主端点无写防护（bundle 同语义），但 normalize base 回填保留归档态
  r = await api('PUT', '/api/memberships/' + archMem, { note: '编辑已归档项' }, token);
  check('PUT 编辑保留归档态', r.status === 200 && r.body.archived === true && r.body.archivedAt === memArchAt, JSON.stringify(r.body).slice(0, 150));

  // 4. 统计/动态/临期过滤
  r = await api('GET', '/api/assets/stats', undefined, token);
  check('归档后 stats 余额不含归档卡', r.body.membership.balance === 70, 'balance=' + r.body.membership.balance);
  check('knowledge.count 用全量口径（含归档）', r.body.knowledge.count >= 2, 'count=' + r.body.knowledge.count);
  r = await api('GET', '/api/assets/feed?limit=200', undefined, token);
  check('归档项不进动态流', !(r.body || []).some((x) => (x.sub || '').includes('归档测试')), 'len=' + (r.body || []).length);
  r = await api('GET', '/api/assets/expiring?days=365', undefined, token);
  check('归档项不进临期清单', !(r.body || []).some((x) => x.id === archMem || x.id === archVou || x.id === archKg), 'len=' + (r.body || []).length);

  // 5. 日历过滤：归档项不进 ICS
  r = await fetch(BASE + '/api/calendar.ics');
  const icsText = await r.text();
  check('归档项不进日历', r.status === 200 && !icsText.includes('归档测试'), 'len=' + icsText.length);

  // 6. 恢复：解除归档后一切回归
  r = await api('POST', '/api/memberships/' + archMem + '/unarchive', {}, token);
  check('会员卡恢复', r.status === 200 && r.body.archived === false && r.body.archivedAt === '', JSON.stringify(r.body).slice(0, 120));
  r = await api('GET', '/api/assets/stats', undefined, token);
  check('恢复后 stats 余额回归', r.body.membership.balance === 570, 'balance=' + r.body.membership.balance);
  r = await api('POST', '/api/memberships/' + archMem + '/txn', { kind: 'consume', amount: 10 }, r.runNo ? token : token);
  check('恢复后 txn 可写', r.status === 201 && r.body.balance === 490, JSON.stringify(r.body).slice(0, 120));

  // ---------- 账单已还款组级联动（v1.5.0）----------
  console.log('\n== bill paid group linkage ==');
  // 造 1 张卡种 + 3 张持卡（2 张进组），各组员有同月账单
  r = await api('POST', '/api/cards', { bank: '联动银行', name: '联动测试卡', level: '白金', org: '银联', annualFee: '480' }, token);
  check('创建卡种', r.status === 201 && r.body.id, 'status=' + r.status);
  const linkCardId = r.body.cardId || r.body.id;
  const mkHolder = async (alias) => {
    const rr = await api('POST', '/api/mycards', { cardId: linkCardId, alias, creditLimit: '50000' }, token);
    return rr.body.id;
  };
  const hA = await mkHolder('联动甲');
  const hB = await mkHolder('联动乙');
  const hC = await mkHolder('联动丙');
  // 建组：甲+乙进组，丙独立
  r = await api('POST', '/api/billgroups', { name: '联动测试组', memberIds: [hA, hB] }, token);
  check('创建账单组(甲+乙)', r.status === 201, JSON.stringify(r.body).slice(0, 120));
  const linkGrpId = r.body.id;
  const mkBill = async (myCardId, amount, dueDate) => {
    const rr = await api('POST', '/api/bills', { myCardId, month: '2026-12', amount, dueDate, paid: '未还' }, token);
    return rr.body.id;
  };
  const bA = await mkBill(hA, 3000, '2026-12-28');
  const bB = await mkBill(hB, 2000, '2026-12-28');
  const bC = await mkBill(hC, 1500, '2026-12-28');

  // 1. 组内联动：甲点标记已还 → 整组（甲+乙）同月已还，丙不动
  r = await api('POST', '/api/bills/' + bA + '/paid', { paid: '已还' }, token);
  check('组内标记已还 → groupLinked', r.status === 200 && r.body.groupLinked === true, JSON.stringify(r.body).slice(0, 150));
  check('组内联动 affected=2', r.body.affected === 2, 'affected=' + r.body.affected);
  r = await api('GET', '/api/bills?paid=' + encodeURIComponent('未还'), undefined, token);
  check('组内整月联动：甲乙已还，仅剩丙未还', (r.body || []).filter((x) => x.month === '2026-12' && [bA, bB, bC].includes(x.id)).length === 1
    && (r.body || []).some((x) => x.id === bC), 'len=' + (r.body || []).length);
  r = await api('GET', '/api/bills', undefined, token);
  const afterLink = new Map((r.body || []).map((x) => [x.id, x]));
  check('联动后甲已还且 paidDate 自动回填', afterLink.get(bA) && afterLink.get(bA).paid === '已还' && !!afterLink.get(bA).paidDate, JSON.stringify(afterLink.get(bA)));
  check('联动后乙已还', afterLink.get(bB) && afterLink.get(bB).paid === '已还', JSON.stringify(afterLink.get(bB)));
  check('丙不联动仍未还', afterLink.get(bC) && afterLink.get(bC).paid === '未还', JSON.stringify(afterLink.get(bC)));

  // 2. 幂等：重复标记不重写 paidDate
  const firstPaidAt = afterLink.get(bA).paidDate;
  r = await api('POST', '/api/bills/' + bA + '/paid', { paid: '已还' }, token);
  check('重复标记幂等', r.status === 200, 'status=' + r.status);
  r = await api('GET', '/api/bills', undefined, token);
  const afterIdem = new Map((r.body || []).map((x) => [x.id, x]));
  check('幂等后 paidDate 未变', afterIdem.get(bA).paidDate === firstPaidAt, firstPaidAt + ' vs ' + afterIdem.get(bA).paidDate);

  // 3. 反向不联动：甲标记未还 → 仅甲恢复未还，乙仍已还
  r = await api('POST', '/api/bills/' + bA + '/paid', { paid: '未还' }, token);
  check('反向标记 → groupLinked=false', r.status === 200 && r.body.groupLinked === false, JSON.stringify(r.body).slice(0, 150));
  r = await api('GET', '/api/bills', undefined, token);
  const afterRev = new Map((r.body || []).map((x) => [x.id, x]));
  check('反向仅本条恢复未还', afterRev.get(bA).paid === '未还' && afterRev.get(bA).paidDate === '', JSON.stringify(afterRev.get(bA)));
  check('乙保持已还', afterRev.get(bB).paid === '已还', JSON.stringify(afterRev.get(bB)));

  // 4. 提醒引擎口径：组内任一未还 → 组提醒仍在
  const { collectReminders } = require(ROOT + '/server/reminder');
  const holders = [hA, hB, hC].map((hid) => ({ id: hid, billGroupId: hid === hC ? '' : linkGrpId, payment: { lastPayDate: '2026-12-10' } }));
  const cfgRules = { billBeforeDays: 30, billOverdueRemind: true };
  const items = collectReminders(holders, { rules: cfgRules, sentLog: {} }, new Date('2026-12-20T10:00:00'), (r.body || []).filter((x) => x.month === '2026-12'));
  const grpItems = items.filter((it) => it.key && it.key.includes('bill:group:' + linkGrpId));
  check('组内一卡已还一卡未还 → 组提醒仍产生', grpItems.length === 1, 'grpItems=' + grpItems.length + ' keys=' + items.map((x) => x.key).join(','));
  // 甲也标记已还后 → 组提醒消失
  await api('POST', '/api/bills/' + bA + '/paid', { paid: '已还' }, token);
  r = await api('GET', '/api/bills', undefined, token);
  const items2 = collectReminders(holders, { rules: cfgRules, sentLog: {} }, new Date('2026-12-20T10:00:00'), (r.body || []).filter((x) => x.month === '2026-12'));
  check('整组标记已还 → 组提醒消失', items2.filter((it) => it.key && it.key.includes('bill:group:' + linkGrpId)).length === 0, 'keys=' + items2.map((x) => x.key).join(','));
  const cItems = items2.filter((it) => it.key && it.key.includes(hC));
  check('丙（未还、不在组）仍有逐卡提醒', cItems.length === 1, 'keys=' + items2.map((x) => x.key).join(','));

  // ---------- 账单已还状态首页显示（v1.5.1）----------
  console.log('\n== billPaid on /api/mycards ==');
  // 独立场景（3 张新持卡，2 张进组），不与上面 2026-12 月的断言互相干扰。
  // 账单月份取各卡 payment.billMonth（与 bills/generate、提醒引擎同口径，随系统日期变化）
  r = await api('POST', '/api/cards', { bank: '状态银行', name: '状态测试卡', level: '金卡', org: '银联', annualFee: '300' }, token);
  check('创建卡种(状态测试)', r.status === 201 && r.body.id, 'status=' + r.status);
  const statCardId = r.body.cardId || r.body.id;
  const mkStatHolder = async (alias) => {
    const rr = await api('POST', '/api/mycards', { cardId: statCardId, alias, creditLimit: '30000' }, token);
    return rr.body.id;
  };
  const sA = await mkStatHolder('状态甲');
  const sB = await mkStatHolder('状态乙');
  const sC = await mkStatHolder('状态丙');
  r = await api('POST', '/api/billgroups', { name: '状态测试组', memberIds: [sA, sB] }, token);
  check('创建账单组(状态甲+乙)', r.status === 201, JSON.stringify(r.body).slice(0, 120));
  const statGrpId = r.body.id;

  // 取本期账单月份；此时三卡均无账单 → billPaid 应为 false（无账单可还）
  r = await api('GET', '/api/mycards', undefined, token);
  const rowOf = (list, id) => (list || []).find((x) => x.id === id) || {};
  let list0 = r.body.data || (Array.isArray(r.body) ? r.body : []);
  check('三卡本期账单月份一致', !!rowOf(list0, sA).payment.billMonth
    && rowOf(list0, sA).payment.billMonth === rowOf(list0, sB).payment.billMonth
    && rowOf(list0, sB).payment.billMonth === rowOf(list0, sC).payment.billMonth,
    [sA, sB, sC].map((id) => rowOf(list0, id).payment.billMonth).join('/'));
  check('无账单时组内甲 billPaid=false', rowOf(list0, sA).payment.billPaid === false, JSON.stringify(rowOf(list0, sA).payment));
  const bmA = rowOf(list0, sA).payment.billMonth;

  const mkStatBill = async (myCardId, amount) => {
    const rr = await api('POST', '/api/bills', { myCardId, month: bmA, amount, dueDate: bmA + '-28', paid: '未还' }, token);
    return rr.body.id;
  };
  const sbA = await mkStatBill(sA, 1000);
  const sbB = await mkStatBill(sB, 2000);
  await mkStatBill(sC, 1500);

  // 1. 全部未还：billPaid=false，billPaidPartial=false
  r = await api('GET', '/api/mycards', undefined, token);
  list0 = r.body.data || (Array.isArray(r.body) ? r.body : []);
  check('未标记前：组内甲 billPaid=false', rowOf(list0, sA).payment.billPaid === false, JSON.stringify(rowOf(list0, sA).payment));
  check('未标记前：组内甲 billPaidPartial=false', rowOf(list0, sA).payment.billPaidPartial === false, JSON.stringify(rowOf(list0, sA).payment));
  check('未标记前：组内乙 billPaid=false', rowOf(list0, sB).payment.billPaid === false, JSON.stringify(rowOf(list0, sB).payment));
  check('未标记前：独立丙 billPaid=false', rowOf(list0, sC).payment.billPaid === false, JSON.stringify(rowOf(list0, sC).payment));

  // 2. 甲标记已还（在组内 → 整组同月联动）→ 甲乙 billPaid=true，丙不受影响
  r = await api('POST', '/api/bills/' + sbA + '/paid', { paid: '已还' }, token);
  check('状态组内标记已还 → groupLinked', r.status === 200 && r.body.groupLinked === true, JSON.stringify(r.body).slice(0, 120));
  r = await api('GET', '/api/mycards', undefined, token);
  list0 = r.body.data || (Array.isArray(r.body) ? r.body : []);
  check('整组已还：甲 billPaid=true', rowOf(list0, sA).payment.billPaid === true, JSON.stringify(rowOf(list0, sA).payment));
  check('整组已还：乙 billPaid=true（组级联动）', rowOf(list0, sB).payment.billPaid === true, JSON.stringify(rowOf(list0, sB).payment));
  check('整组已还：独立丙 billPaid=false', rowOf(list0, sC).payment.billPaid === false, JSON.stringify(rowOf(list0, sC).payment));

  // 3. 反向标记未还（不联动）→ 组内一已还一未还：组口径 billPaid=false，billPaidPartial=true
  r = await api('POST', '/api/bills/' + sbA + '/paid', { paid: '未还' }, token);
  check('状态组反向标记 → 不联动', r.status === 200 && r.body.groupLinked === false, JSON.stringify(r.body).slice(0, 120));
  r = await api('GET', '/api/mycards', undefined, token);
  list0 = r.body.data || (Array.isArray(r.body) ? r.body : []);
  check('组内一已还一未还：甲 billPaid=false', rowOf(list0, sA).payment.billPaid === false, JSON.stringify(rowOf(list0, sA).payment));
  check('组内一已还一未还：乙 billPaid=false（同组口径）', rowOf(list0, sB).payment.billPaid === false, JSON.stringify(rowOf(list0, sB).payment));
  check('组内一已还一未还：甲 billPaidPartial=true', rowOf(list0, sA).payment.billPaidPartial === true, JSON.stringify(rowOf(list0, sA).payment));
  check('组内一已还一未还：乙 billPaidPartial=true', rowOf(list0, sB).payment.billPaidPartial === true, JSON.stringify(rowOf(list0, sB).payment));

  // 4. 再次标记已还 → 整组 billPaid 翻回 true
  await api('POST', '/api/bills/' + sbA + '/paid', { paid: '已还' }, token);
  r = await api('GET', '/api/mycards', undefined, token);
  list0 = r.body.data || (Array.isArray(r.body) ? r.body : []);
  check('重标已还：甲 billPaid=true', rowOf(list0, sA).payment.billPaid === true, JSON.stringify(rowOf(list0, sA).payment));
  check('重标已还：乙 billPaid=true', rowOf(list0, sB).payment.billPaid === true, JSON.stringify(rowOf(list0, sB).payment));
  check('重标已还：甲 billPaidPartial=false', rowOf(list0, sA).payment.billPaidPartial === false, JSON.stringify(rowOf(list0, sA).payment));
  check('状态组存在（清理前置）', !!statGrpId, 'statGrpId=' + statGrpId);

  // ---------- 清理 ----------
  console.log('\n== cleanup ==');
  r = await api('DELETE', '/api/knowledge/' + kgId, undefined, token);
  check('删除知识库资源', r.status === 200, 'status=' + r.status);
  r = await api('DELETE', '/api/vouchers/' + vouCard, undefined, token);
  check('删除券', r.status === 200, 'status=' + r.status);
  r = await api('DELETE', '/api/memberships/' + memId, undefined, token);
  check('删除会员卡', r.status === 200, 'status=' + r.status);

  console.log('\n========== 结果 ==========');
  console.log('通过 ' + pass + ' / 失败 ' + fail);
  if (failures.length) { console.log('失败项:\n  - ' + failures.join('\n  - ')); }
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('测试脚本异常:', e); process.exit(2); });
