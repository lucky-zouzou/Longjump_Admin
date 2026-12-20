'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useWholesaleLanguage, WholesaleLanguageSwitch } from './wholesale-language';
import { useDirtyGuard, useVisibleRefresh } from './workspace-hooks';
import './website-leads.css';
// API records are permission-scoped joined business rows.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const applicationSource = 'distributor-application';
const applicationStates: Record<string, [string, string]> = {
  new: ['待审核', 'Menunggu tinjauan'],
  following: ['核实中', 'Dalam verifikasi'],
  quoted: ['已报价', 'Ditawarkan'],
  converted: ['已通过', 'Disetujui'],
  closed: ['未通过', 'Tidak disetujui'],
};
const stateNames: Record<string, [string, string]> = {
  new: ['待联系', 'Baru'],
  following: ['跟进中', 'Diproses'],
  quoted: ['已报价', 'Ditawarkan'],
  converted: ['已转客户', 'Pelanggan'],
  closed: ['已关闭', 'Ditutup'],
};
const orderStates: Record<string, [string, string]> = {
  pending: ['待审核', 'Menunggu pemeriksaan'],
  approved: ['待打包', 'Menunggu pengemasan'],
  packing: ['打包中', 'Dikemas'],
  partial: ['部分发货', 'Dikirim sebagian'],
  completed: ['已完成发货', 'Pengiriman selesai'],
  closed: ['部分发货已结单', 'Ditutup sebagian'],
  rejected: ['已驳回', 'Ditolak'],
  cancelled: ['已取消', 'Dibatalkan'],
};
const kindNames: Record<string, [string, string]> = {
  wholesale: ['批发', 'Grosir'],
  oem: ['OEM 定制', 'OEM'],
  unclassified: ['待分类', 'Belum diklasifikasi'],
};
async function json(response: Response) {
  const result = await response.json();
  if (!response.ok) throw Error(result.error || '请求失败');
  return result;
}

type LeadProps = {
  initialId?: string;
  sourceMode?: 'applications' | 'website';
  actor: Row;
  onOrder: (lead: Row) => Promise<void>;
  onOpenOrder: (id: string) => Promise<void>;
};
const initial = { status: '', kind: '', queue: '', search: '', page: 1, id: '' };
const paths = {
  search: 'M17 17l4 4M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z',
  refresh: 'M20 6v5h-5M4 18v-5h5M20 11a8 8 0 0 0-14-4M4 13a8 8 0 0 0 14 4',
  assign: 'M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM3 20a7 6 0 0 1 13-3M19 10v6m-3-3h6',
  due: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  right: 'm9 6 6 6-6 6',
  left: 'm15 6-6 6 6 6',
  close: 'M6 6l12 12M6 18 18 6',
  copy: 'M9 9h11v12H9zM4 15V3h11v2',
};
function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
const displayName = (lead: Row) => lead.profile.name || lead.profile.contact || lead.external_id;
const hasOwner = (lead: Row) => Boolean(lead.owner_id && Number(lead.owner_active));
const countryNames: Record<string, string> = {
  印尼: 'Indonesia',
  马来西亚: 'Malaysia',
  泰国: 'Thailand',
  越南: 'Vietnam',
  菲律宾: 'Filipina',
};
const region = (lead: Row, id: boolean) =>
  [id ? countryNames[lead.country] || lead.country : lead.country, lead.profile.city].filter(Boolean).join(' · ') || '—';
const contactOf = (lead: Row) => lead.profile.phone || lead.profile.email || lead.sourceData.details.contact;
function requestText(lead: Row) {
  const d = lead.sourceData.details;
  if (lead.source === applicationSource) return [d.customFields?.Platform, d.customFields?.Akun].filter(Boolean).join(' · ') || d.note;
  return (
    d.items.map((i: Row) => [i.name || i.productId, i.quantity].filter(Boolean).join(' × ')).join(', ') ||
    [d.quantity, d.timeline, d.note].filter(Boolean).join(' · ') ||
    d.topic
  );
}
function Status({ lead }: { lead: Row }) {
  const { language } = useWholesaleLanguage();
  const states = lead.source === applicationSource ? applicationStates : stateNames;
  return <span className={'wl-status is-' + lead.status}>{states[lead.status]?.[language === 'id' ? 1 : 0] || '—'}</span>;
}
function CopyText({ value, label }: { value: string; label: string }) {
  const { language } = useWholesaleLanguage();
  const [result, setResult] = useState('');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <span className="wl-copy">
      <span>{value}</span>
      <button
        type="button"
        className="wl-icon"
        title={label}
        aria-label={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setResult(language === 'id' ? 'Disalin' : '已复制');
          } catch {
            setResult(language === 'id' ? 'Salin manual' : '请手动复制');
          }
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setResult(''), 2400);
        }}
      >
        <Icon name="copy" />
      </button>
      <small role="status">{result}</small>
    </span>
  );
}

export default function WebsiteLeads({ actor, onOrder, onOpenOrder, sourceMode = 'website', initialId = '' }: LeadProps) {
  const { language, stamp, setLanguage } = useWholesaleLanguage(),
    id = language === 'id',
    tr = (zh: string, indo: string) => (id ? indo : zh);
  const applications = sourceMode === 'applications',
    admin = actor.role === '管理员';
  const source = applications ? applicationSource : 'website',
    states = applications ? applicationStates : stateNames;
  const [filters, setFilters] = useState(() => ({ ...initial, id: initialId })),
    [query, setQuery] = useState(''),
    [composing, setComposing] = useState(false);
  const [data, setData] = useState<Row | null>(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  const [shareMessage, setShareMessage] = useState(''),
    [pending, setPending] = useState(true);
  // Keep the original reading order when a save moves a lead to the top or out of the filter.
  const [sequence, setSequence] = useState<string[]>([]);
  const leave = useDirtyGuard(false),
    retry = useRef<{ key: string; id: string } | null>(null),
    generation = useRef(0);
  const board = useRef<HTMLDivElement>(null);
  const params = new URLSearchParams({ ...filters, source, page: String(filters.page), listOnly: filters.id ? '0' : '1' }).toString();
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const seq = ++generation.current;
      const timeout = AbortSignal.timeout(20000);
      const reply = await fetch('/api/website-leads?' + params, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        cache: 'no-store',
      })
        .then(json)
        .then(
          next => ({ next, error: '' }),
          e => ({ next: null, error: e instanceof Error ? e.message : String(e) })
        );
      if (signal?.aborted || seq !== generation.current) return null;
      setData(reply.next);
      setError(reply.error);
      setPending(false);
      return reply.next;
    },
    [params]
  );
  useEffect(() => {
    const controller = new AbortController();
    // Wait for this render to commit. A cancelled query must not start another request.
    queueMicrotask(() => {
      if (!controller.signal.aborted) void load(controller.signal);
    });
    return () => controller.abort();
  }, [load]);
  // While editing, a background result must never replace the selected version.
  useVisibleRefresh(load, 15000, !busy && !filters.id && !pending, true);
  const select = (next: Partial<typeof filters>) => {
    if (busy || !leave()) return;
    const values = { ...filters, ...next };
    if (Object.keys(values).every(key => values[key as keyof typeof values] === filters[key as keyof typeof filters])) return;
    generation.current++;
    setFilters(values);
    setNotice('');
    setError('');
    setPending(true);
  };
  const filter = (values: Partial<typeof filters>) => select({ id: '', page: 1, search: query.trim(), ...values });
  const reset = () => {
    setQuery('');
    filter(initial);
  };
  useEffect(() => {
    if (composing || filters.id || query.trim() === filters.search) return;
    const timer = window.setTimeout(() => {
      generation.current++;
      setPending(true);
      setError('');
      setNotice('');
      setFilters(prev => ({ ...prev, search: query.trim(), page: 1, id: '' }));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [query, filters.search, filters.id, composing]);
  const reload = () => {
    if (!busy && leave()) {
      setPending(true);
      setError('');
      void load();
    }
  };
  const mutate = async (payload: Row) => {
    generation.current++;
    const key = JSON.stringify(payload);
    if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await json(
        await fetch('/api/website-leads', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...payload, operationId: retry.current.id }),
          signal: AbortSignal.timeout(30000),
        })
      );
      retry.current = null;
      if (await load()) setNotice(tr('已保存', 'Tersimpan'));
      else {
        setData(null);
        setError(tr('已保存，刷新失败。请重新读取核对。', 'Tersimpan. Muat ulang untuk memeriksa data.'));
      }
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('保存失败', 'Gagal menyimpan'));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const openOrder = async (task: () => Promise<void>) => {
    if (busy || !leave()) return;
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : tr('打开失败', 'Tidak dapat membuka'));
    } finally {
      setBusy(false);
    }
  };
  const selected = filters.id,
    active = data?.detail?.id === selected ? data.detail : null;
  const filtered = Boolean(filters.status || filters.kind || filters.queue || query);
  const rows: Row[] = data?.records || [],
    all = data?.counts.reduce((sum: number, r: Row) => sum + Number(r.n), 0);
  const loading = pending && !selected;
  const turnPage = (page: number) => {
    select({ page });
    board.current?.scrollIntoView({ block: 'start' });
  };
  const queues = [
    ...(admin ? [{ key: 'pool', icon: 'assign' as const, text: tr('待分配', 'Belum ditugaskan'), count: data?.poolCount }] : []),
    { key: 'due', icon: 'due' as const, text: tr('到期跟进', 'Jatuh tempo'), count: data?.dueCount },
  ];
  return (
    <section className="website-leads" data-mode={sourceMode}>
      <div className="wl-heading">
        <h3>{applications ? tr('分销入驻审核', 'Pendaftaran mitra') : tr('网站询盘', 'Permintaan situs')}</h3>
        <div className="wl-head-actions">
          {!applications && (
            <>
              <WholesaleLanguageSwitch />
              <button className="wl-alternate" type="button" lang={id ? 'zh-CN' : 'id'} onClick={() => setLanguage(id ? 'zh' : 'id')}>
                {id ? '中文' : 'Indonesia'}
              </button>
            </>
          )}
          {applications && (
            <>
              <a className="btn" href="/distributor/apply" target="_blank" rel="noreferrer">
                {tr('打开公开申请页', 'Buka formulir publik')} ↗
              </a>
              <button
                className="btn"
                onClick={async () => {
                  const url = new URL('/distributor/apply', window.location.origin).href;
                  try {
                    await navigator.clipboard.writeText(url);
                    setShareMessage(tr('公开申请地址已复制', 'Tautan pendaftaran disalin'));
                  } catch {
                    setShareMessage(url);
                  }
                }}
              >
                {tr('复制推广链接', 'Salin tautan pendaftaran')}
              </button>
            </>
          )}
          <button className="btn wl-refresh" disabled={busy || pending} onClick={reload} aria-label={tr('刷新', 'Muat ulang')}>
            <Icon name="refresh" />
            <span>{tr('刷新', 'Muat ulang')}</span>
          </button>
        </div>
      </div>
      {shareMessage && (
        <p className="wl-message" role="status">
          {shareMessage}
        </p>
      )}
      <div className="wl-board" ref={board}>
        <div className="wl-tools">
          <div className="wl-stages" role="group" aria-label={tr('按状态筛选', 'Filter status')}>
            {[['', tr('全部', 'Semua')], ...Object.entries(states).map(([k, v]) => [k, v[id ? 1 : 0]])].map(([key, label]) => (
              <button type="button" key={key} aria-pressed={filters.status === key} onClick={() => filter({ status: key })}>
                {label}
                <b>{!data ? '—' : key ? (data.counts.find((r: Row) => r.status === key)?.n ?? 0) : all}</b>
              </button>
            ))}
          </div>
          <form
            className="wl-filters"
            role="search"
            onSubmit={e => {
              e.preventDefault();
              if (!composing) filter({});
            }}
          >
            <div className="wl-search">
              <button className="wl-icon" type="submit" aria-label={tr('搜索', 'Cari')}>
                <Icon name="search" />
              </button>
              <input
                aria-label={tr('搜索客户、电话或编号', 'Cari pelanggan, telepon atau nomor')}
                placeholder={tr('客户、电话或编号', 'Nama, HP, nomor')}
                maxLength={100}
                value={query}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={() => setComposing(false)}
                onChange={e => setQuery(e.target.value)}
              />
              {query && (
                <button
                  className="wl-icon"
                  type="button"
                  aria-label={tr('清空搜索', 'Hapus pencarian')}
                  onClick={() => {
                    setQuery('');
                    filter({ search: '' });
                  }}
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
            <select aria-label={tr('业务分类', 'Jenis bisnis')} value={filters.kind} onChange={e => filter({ kind: e.target.value })}>
              <option value="">{tr('全部业务', 'Semua bisnis')}</option>
              {Object.entries(kindNames).map(([v, n]) => (
                <option key={v} value={v}>
                  {n[id ? 1 : 0]}
                </option>
              ))}
              <option value="other_country">{tr('其他国家', 'Negara lain')}</option>
            </select>
            <div className="wl-queues">
              {queues.map(q => (
                <button
                  type="button"
                  key={q.key}
                  aria-pressed={filters.queue === q.key}
                  onClick={() => filter({ queue: filters.queue === q.key ? '' : q.key })}
                >
                  <Icon name={q.icon} />
                  {q.text}
                  <b>{q.count ?? '—'}</b>
                </button>
              ))}
              {filtered && (
                <button type="button" className="wl-reset" onClick={reset}>
                  {tr('重置', 'Atur ulang')}
                </button>
              )}
            </div>
          </form>
          <div className="wl-grid wl-columns" aria-hidden="true">
            <span>{tr('客户 / 联系方式', 'Pelanggan / kontak')}</span>
            <span>{tr('业务 / 地区', 'Bisnis / wilayah')}</span>
            <span>{applications ? tr('平台 / 账号', 'Platform / akun') : tr('询盘需求', 'Permintaan')}</span>
            <span>{tr('负责人', 'PIC')}</span>
            <span>{tr('下次跟进', 'Tindak lanjut')}</span>
            <span>{tr('状态', 'Status')}</span>
            <span>{tr('操作', 'Aksi')}</span>
          </div>
        </div>
        {!selected && error && (
          <p role="alert" className="wl-message warn">
            {error}{' '}
            <button className="wl-reset" onClick={reload}>
              {tr('重试', 'Coba lagi')}
            </button>
          </p>
        )}
        <div aria-busy={loading} className="wl-results">
          {!data && !error ? (
            <p className="wl-empty" role="status">
              {tr('正在读取…', 'Memuat…')}
            </p>
          ) : rows.length ? (
            rows.map(lead => {
              const assigned = hasOwner(lead),
                date = lead.next_follow_up && !['converted', 'closed'].includes(lead.status) ? lead.next_follow_up : '';
              const overdue = date && date < data!.today,
                today = date && date === data!.today;
              const action = lead.customer_id
                ? tr('订单', 'Pesanan')
                : lead.status === 'closed'
                  ? tr('查看', 'Lihat')
                  : admin && (!assigned || lead.assignment_state === 'source_changed')
                    ? tr('分配', 'Tugaskan')
                    : tr('跟进', 'Tindak lanjut');
              const contact = contactOf(lead) || lead.external_id,
                summary = requestText(lead) || lead.external_id;
              return (
                <button
                  type="button"
                  className="wl-row wl-grid"
                  key={lead.id}
                  aria-haspopup="dialog"
                  aria-current={lead.id === selected ? true : undefined}
                  disabled={loading || query.trim() !== filters.search}
                  onClick={() => {
                    setSequence(rows.map(r => r.id));
                    select({ id: lead.id });
                  }}
                >
                  <span className="wl-person">
                    <span aria-hidden="true" className="wl-initial">
                      {Array.from(String(displayName(lead)))[0]?.toLocaleUpperCase()}
                    </span>
                    <strong title={displayName(lead)}>{displayName(lead)}</strong>
                    <small title={contact}>{contact}</small>
                  </span>
                  <span className="wl-kind">
                    <span>{kindNames[lead.business_kind]?.[id ? 1 : 0]}</span>
                    <small title={region(lead, id)}>{region(lead, id)}</small>
                  </span>
                  <span className="wl-demand">
                    <span title={[summary, lead.sourceData.details.note].filter(Boolean).join(' · ')}>{summary}</span>
                    <small>{stamp(lead.source_created_at)}</small>
                  </span>
                  <span className={'wl-owner' + (assigned ? '' : ' is-pool')} title={lead.owner_name || undefined}>
                    <span>{assigned ? lead.owner_name : tr('待分配', 'Belum ada')}</span>
                    {lead.assignment_state === 'source_changed' && (
                      <small className="wl-danger">{tr('归属有变', 'Perlu dicek')}</small>
                    )}
                  </span>
                  <span title={date || undefined} className={'wl-due' + (overdue ? ' wl-danger' : today ? ' is-today' : '')}>
                    {date ? (
                      <>
                        {date}
                        {(overdue || today) && <small>{overdue ? tr('已逾期', 'Terlambat') : tr('今天', 'Hari ini')}</small>}
                      </>
                    ) : (
                      '—'
                    )}
                  </span>
                  <Status lead={lead} />
                  <span className="wl-action">
                    {action}
                    <Icon name="right" />
                  </span>
                </button>
              );
            })
          ) : (
            !error && (
              <div className="wl-empty" role="status">
                {filtered ? (
                  <>
                    {tr('没有符合条件的记录', 'Tidak ada hasil')}{' '}
                    <button type="button" className="wl-reset" onClick={reset}>
                      {tr('清除筛选', 'Hapus filter')}
                    </button>
                  </>
                ) : applications ? (
                  tr('暂无分销申请', 'Belum ada pendaftaran mitra')
                ) : (
                  tr('暂未收到网站询盘', 'Belum ada permintaan situs')
                )}
              </div>
            )
          )}
        </div>
        {data && data.total > 0 && (
          <div className="wl-pager">
            <span role="status">{tr('共 ' + data.total + ' 条', data.total + ' hasil')}</span>
            <button
              type="button"
              className="wl-icon"
              aria-label={tr('上一页', 'Sebelumnya')}
              disabled={loading || data.page <= 1}
              onClick={() => turnPage(data.page - 1)}
            >
              <Icon name="left" />
            </button>
            <span>
              {data.page} / {data.pages}
            </span>
            <button
              type="button"
              className="wl-icon"
              aria-label={tr('下一页', 'Berikutnya')}
              disabled={loading || data.page >= data.pages}
              onClick={() => turnPage(data.page + 1)}
            >
              <Icon name="right" />
            </button>
          </div>
        )}
      </div>
      {selected && (
        <LeadDrawer
          title={applications ? tr('分销申请', 'Pendaftaran mitra') : tr('询盘详情', 'Detail permintaan')}
          busy={busy}
          ids={sequence}
          current={selected}
          select={id => select({ id })}
        >
          {error && (
            <p className="wl-message warn" role="alert">
              {error}{' '}
              <button className="wl-reset" disabled={busy} onClick={reload}>
                {tr('重新读取', 'Muat ulang')}
              </button>
            </p>
          )}
          {notice && (
            <p className="wl-message" role="status">
              {notice}
            </p>
          )}
          {active ? (
            <LeadDetail
              key={active.id + ':' + active.version}
              data={data!}
              actor={actor}
              busy={busy || pending}
              mutate={mutate}
              select={id => select({ id })}
              onOrder={lead => openOrder(() => onOrder(lead))}
              onOpenOrder={id => openOrder(() => onOpenOrder(id))}
            />
          ) : (
            !error && (
              <p className="wl-empty" role="status">
                {tr('正在读取…', 'Memuat…')}
              </p>
            )
          )}
        </LeadDrawer>
      )}
    </section>
  );
}

function LeadDrawer({
  title,
  busy,
  ids,
  current,
  select,
  children,
}: {
  title: string;
  busy: boolean;
  ids: string[];
  current: string;
  select: (id: string) => void;
  children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    pos = ids.indexOf(current);
  const { language } = useWholesaleLanguage(),
    id = language === 'id';
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className="wl-drawer"
      ref={dialog}
      aria-label={title}
      onCancel={e => {
        e.preventDefault();
        select('');
      }}
      onPointerDown={e => {
        if (e.target === e.currentTarget && e.clientX < e.currentTarget.getBoundingClientRect().left) select('');
      }}
    >
      <div className="wl-drawer-head">
        <strong>{title}</strong>
        {pos >= 0 ? (
          <>
            <button
              type="button"
              className="wl-icon"
              aria-label={id ? 'Sebelumnya' : '上一条'}
              disabled={busy || pos === 0}
              onClick={() => select(ids[pos - 1])}
            >
              <Icon name="left" />
            </button>
            <span>
              {pos + 1} / {ids.length}
            </span>
            <button
              type="button"
              className="wl-icon"
              aria-label={id ? 'Berikutnya' : '下一条'}
              disabled={busy || pos === ids.length - 1}
              onClick={() => select(ids[pos + 1])}
            >
              <Icon name="right" />
            </button>
          </>
        ) : (
          <button type="button" className="wl-reset" disabled={busy} onClick={() => select(ids[0])}>
            {id ? 'Kembali' : '返回列表首条'}
          </button>
        )}
        <button type="button" className="wl-icon" aria-label={id ? 'Tutup' : '关闭详情'} disabled={busy} onClick={() => select('')}>
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

function LeadDetail({
  data,
  actor,
  busy,
  mutate,
  select,
  onOrder,
  onOpenOrder,
}: {
  data: Row;
  actor: Row;
  busy: boolean;
  mutate: (p: Row) => Promise<boolean>;
  select: (id: string) => void;
  onOrder: (l: Row) => Promise<void>;
  onOpenOrder: (id: string) => Promise<void>;
}) {
  const { language, stamp, money } = useWholesaleLanguage(),
    tr = (zh: string, id: string) => (language === 'id' ? id : zh),
    l = data.detail,
    source = l.sourceData,
    base = { id: l.id, version: l.version };
  const application = l.source === applicationSource,
    states = application ? applicationStates : stateNames,
    reviewer = !application || actor.role === '管理员';
  const [p, setP] = useState<Row>(l.profile),
    [status, setStatus] = useState(l.status),
    [note, setNote] = useState(''),
    [next, setNext] = useState(l.next_follow_up || ''),
    [owner, setOwner] = useState(hasOwner(l) ? l.owner_id : ''),
    [reason, setReason] = useState(''),
    [mapping, setMapping] = useState(false),
    [country, setCountry] = useState(l.country || ''),
    [kind, setKind] = useState(l.business_kind),
    [qualify, setQualify] = useState(''),
    [customer, setCustomer] = useState(''),
    [identity, setIdentity] = useState(false),
    [conversion, setConversion] = useState(''),
    [dirty, setDirty] = useState(false);
  useDirtyGuard(dirty);
  const save = async (action: string, values: Row) => {
    const otherChanges =
      (action !== 'follow' &&
        (JSON.stringify(p) !== JSON.stringify(l.profile) ||
          status !== l.status ||
          note !== '' ||
          next !== (l.next_follow_up || ''))) ||
      (action !== 'assign' && (owner !== (hasOwner(l) ? l.owner_id : '') || reason !== '' || mapping)) ||
      (action !== 'qualify' && (country !== (l.country || '') || kind !== l.business_kind || qualify !== '')) ||
      (!['convert', 'rejectApplication'].includes(action) && (customer !== '' || identity || conversion !== ''));
    if (
      otherChanges &&
      !window.confirm(
        tr(
          '本次只保存当前操作，其他未保存的修改会清除。是否继续？',
          'Hanya bagian ini yang disimpan. Perubahan di bagian lain akan dihapus. Lanjutkan?'
        )
      )
    )
      return;
    if (await mutate({ ...base, action, ...values })) setDirty(false);
  };
  const field = (zh: string, id: string, key: string, max: number) => (
    <label className="wh-field">
      <span>{tr(zh, id)}</span>
      <input
        maxLength={max}
        value={p[key] || ''}
        onChange={e => {
          setP({ ...p, [key]: e.target.value });
          setDirty(true);
        }}
      />
    </label>
  );
  const admin = actor.role === '管理员',
    assigned = hasOwner(l),
    d = source.details;
  const requiredFields: Record<string, string> = {
    name: tr('客户名称', 'Nama'),
    companyShortName: tr('公司简称', 'Nama singkat'),
    contact: tr('联系人', 'Kontak'),
    phone: tr('电话', 'Telepon'),
    city: tr('城市', 'Kota'),
    address: tr('收货地址', 'Alamat'),
  };
  // Conversion always reads the saved profile on the server, never the unsaved form.
  const missing = Object.entries(requiredFields)
    .filter(([k]) => !l.profile[k]?.trim())
    .map(([, name]) => name);
  const allowed = l.country === '印尼' && l.business_kind === 'wholesale';
  const block =
    l.status === 'closed'
      ? tr('已关闭，请先恢复跟进。', 'Buka kembali tindak lanjut terlebih dahulu.')
      : !assigned
        ? tr('请先由管理员分配有效负责人。', 'Minta administrator menetapkan penanggung jawab aktif.')
        : !allowed
          ? tr('仅已核实的印尼批发需求可转客户。', 'Hanya permintaan grosir Indonesia terverifikasi yang dapat dikonversi.')
          : '';
  const [editProfile, setEditProfile] = useState(false);
  const recent = [...data.events].reverse().find((e: Row) => e.detail.note);
  const [pane, setPane] = useState(
    l.customer_id ? 'orders' : admin && (!assigned || l.assignment_state === 'source_changed') ? 'assign' : 'follow'
  );
  const tabs = [
    ...(!l.customer_id ? [['follow', tr('跟进', 'Tindak lanjut')]] : []),
    ...(admin ? [['assign', tr('负责人及业务', 'Penugasan')]] : []),
    ['orders', l.customer_id ? tr('客户与订单', 'Pesanan') : application ? tr('入驻审核', 'Tinjauan') : tr('转客户', 'Konversi')],
    ['history', tr('记录', 'Riwayat')],
  ];
  const eventText: Record<string, string> = {
    分配销售: 'Penugasan',
    销售跟进: 'Tindak lanjut',
    确认业务范围: 'Konfirmasi lingkup',
    未通过分销申请: 'Pendaftaran ditolak',
    接收网站询盘: 'Permintaan diterima',
    网站询盘更新: 'Pembaruan situs',
    收到分销申请: 'Pendaftaran diterima',
    网站同步: 'Sinkronisasi situs',
  };
  return (
    <div className="wl-detail">
      <div className="wl-identity">
        <div>
          <h4>{displayName(l)}</h4>
          <Status lead={l} />
        </div>
        <div className="wl-meta">
          <span>{kindNames[l.business_kind]?.[language === 'id' ? 1 : 0]}</span>
          <span>{region(l, language === 'id')}</span>
          <span>{assigned ? l.owner_name : tr('待分配', 'Belum ditugaskan')}</span>
        </div>
        {l.assignment_state === 'source_changed' && (
          <p className="wl-danger">
            {tr('网站负责人有变，请管理员核对。', 'Penanggung jawab di situs berubah. Perlu verifikasi admin.')}
          </p>
        )}
        <div className="wl-contacts">
          {l.profile.contact && l.profile.contact !== displayName(l) && <span>{l.profile.contact}</span>}
          {contactOf(l) && <CopyText value={contactOf(l)} label={tr('复制联系方式', 'Salin kontak')} />}
          {l.profile.phone && l.profile.email && <CopyText value={l.profile.email} label={tr('复制邮箱', 'Salin email')} />}
        </div>
      </div>
      <details className="wl-source">
        <summary>
          <span>{tr('原始需求', 'Permintaan asli')}</span>
          <span>{[requestText(l), d.items.length && d.note].filter(Boolean).join(' · ') || l.external_id}</span>
        </summary>
        <div className="wl-origin">
          <CopyText value={l.external_id} label={tr('复制编号', 'Salin nomor')} />
          <p>
            {stamp(l.source_created_at)} · {tr('网站版本', 'Versi situs')} {l.source_revision}
          </p>
          <p>{[d.name, d.company, d.contactType, d.contact].filter(Boolean).join(' · ')}</p>
          <p>{[d.country, d.city, d.address, d.topic, d.buyerType].filter(Boolean).join(' · ')}</p>
          {d.note && <p>{d.note}</p>}
          {Object.entries(d.customFields || {}).map(([key, value]) => (
            <p key={key}>
              {key} · {String(value)}
            </p>
          ))}
          {(d.quantity || d.timeline) && (
            <p>
              {tr('采购总量 / 时间要求', 'Jumlah / jadwal')} · {d.quantity || '—'} / {d.timeline || '—'}
            </p>
          )}
          {d.items.map((r: Row, i: number) => (
            <p key={i}>
              {r.productId} {r.name} × {r.quantity}
            </p>
          ))}
          {source.salesNote && (
            <p>
              {tr('网站跟进备注', 'Catatan situs')} · {source.salesNote}
            </p>
          )}
        </div>
      </details>
      <div className="wl-sections" role="group" aria-label={tr('处理询盘', 'Proses permintaan')}>
        {tabs.map(([key, title]) => (
          <button key={key} type="button" disabled={busy} aria-pressed={pane === key} onClick={() => setPane(key)}>
            {title}
            {key === 'history' && <small>{data.events.length}</small>}
          </button>
        ))}
      </div>
      <fieldset className="wl-content" disabled={busy}>
        {pane === 'follow' && (
          <form
            className="wl-section"
            onSubmit={e => {
              e.preventDefault();
              void save('follow', { profile: p, status, note, nextFollowUp: next });
            }}
          >
            {recent && (
              <details className="wl-last">
                <summary>
                  {tr('上次跟进', 'Catatan terakhir')} · {stamp(recent.created_at)}
                </summary>
                <p>{recent.detail.note}</p>
              </details>
            )}
            <div className="wl-fields">
              <label className="wh-field">
                <span>{tr('跟进状态', 'Status')}</span>
                <select
                  value={status}
                  onChange={e => {
                    setStatus(e.target.value);
                    setDirty(true);
                  }}
                >
                  {Object.entries(states)
                    .filter(([v]) => v !== 'converted' && (v !== 'closed' || reviewer || l.status === 'closed'))
                    .map(([v, n]) => (
                      <option key={v} value={v}>
                        {n[language === 'id' ? 1 : 0]}
                      </option>
                    ))}
                </select>
              </label>
              <label className="wh-field">
                <span>{tr('下次跟进日期', 'Tindak lanjut berikutnya')}</span>
                <input
                  type="date"
                  value={next}
                  onChange={e => {
                    setNext(e.target.value);
                    setDirty(true);
                  }}
                />
              </label>
            </div>
            <label className="wh-field">
              <span>{tr('本次沟通与下一步', 'Hasil komunikasi & langkah berikutnya')}</span>
              <textarea
                required
                minLength={2}
                maxLength={2000}
                value={note}
                onChange={e => {
                  setNote(e.target.value);
                  setDirty(true);
                }}
              />
            </label>
            <details className="wl-profile" open={editProfile} onToggle={e => setEditProfile(e.currentTarget.open)}>
              <summary>
                {tr('编辑客户资料', 'Edit profil pelanggan')}
                {missing.length > 0 && (
                  <small>{tr('新建客户还缺 ' + missing.length + ' 项', missing.length + ' data belum lengkap')}</small>
                )}
              </summary>
              <div className="wl-fields">
                {field('客户 / 公司名称', 'Nama pelanggan / perusahaan', 'name', 120)}
                {field('公司简称（新建客户必填）', 'Nama singkat perusahaan (wajib untuk pelanggan baru)', 'companyShortName', 80)}
                {field('联系人', 'Kontak', 'contact', 100)}
                {field('电话 / WhatsApp', 'Telepon / WhatsApp', 'phone', 60)}
                {field('邮箱（可选）', 'Email (opsional)', 'email', 160)}
                {field('城市', 'Kota', 'city', 100)}
                {field('收货地址', 'Alamat pengiriman', 'address', 600)}
              </div>
            </details>
            <button className="btn primary" disabled={busy}>
              {tr('保存跟进', 'Simpan tindak lanjut')}
            </button>
          </form>
        )}
        {pane === 'assign' && admin && (
          <>
            <div className="wl-section">
              <p className="wh-copy">
                {tr('网站销售', 'Sales situs')}:{' '}
                {source.assignee.name || source.assignee.email || source.assignee.id || tr('未分配', 'Belum ditugaskan')}
              </p>
              <form
                onSubmit={e => {
                  e.preventDefault();
                  void save('assign', { ownerId: owner, reason, saveMapping: mapping });
                }}
              >
                <label className="wh-field">
                  <span>{tr('销售负责人', 'Penanggung jawab')}</span>
                  <select
                    required
                    value={owner}
                    onChange={e => {
                      setOwner(e.target.value);
                      setDirty(true);
                    }}
                  >
                    <option value="">{tr('选择负责人', 'Pilih penanggung jawab')}</option>
                    {data.users.map((u: Row) => (
                      <option key={u.id} value={u.id}>
                        {u.name} · {u.email}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="wh-field">
                  <span>{tr('分配依据', 'Dasar penugasan')}</span>
                  <input
                    required
                    minLength={4}
                    maxLength={500}
                    value={reason}
                    onChange={e => {
                      setReason(e.target.value);
                      setDirty(true);
                    }}
                  />
                </label>
                {l.source_owner_id && (
                  <label className="wl-check">
                    <input
                      type="checkbox"
                      checked={mapping}
                      onChange={e => {
                        setMapping(e.target.checked);
                        setDirty(true);
                      }}
                    />
                    {tr('同一网站销售的新询盘自动分给此人', 'Simpan pemetaan kedua akun untuk permintaan baru')}
                  </label>
                )}
                <button className="btn primary" disabled={busy}>
                  {tr('保存负责人', 'Simpan penanggung jawab')}
                </button>
              </form>
            </div>
            {!l.customer_id && actor.role === '管理员' && (
              <details className="wl-section">
                <summary>{tr('确认业务范围', 'Konfirmasi lingkup bisnis')}</summary>
                <form
                  onSubmit={e => {
                    e.preventDefault();
                    void save('qualify', { country, kind, reason: qualify });
                  }}
                >
                  <div className="wl-fields">
                    <label className="wh-field">
                      <span>{tr('实际目的国家', 'Negara tujuan')}</span>
                      <input
                        required
                        maxLength={80}
                        placeholder="Indonesia / 印尼"
                        value={country}
                        onChange={e => {
                          setCountry(e.target.value);
                          setDirty(true);
                        }}
                      />
                    </label>
                    <label className="wh-field">
                      <span>{tr('已确认业务类型', 'Jenis bisnis terkonfirmasi')}</span>
                      <select
                        value={kind}
                        onChange={e => {
                          setKind(e.target.value);
                          setDirty(true);
                        }}
                      >
                        {Object.entries(kindNames).map(([v, n]) => (
                          <option key={v} value={v}>
                            {n[language === 'id' ? 1 : 0]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label className="wh-field">
                    <span>{tr('核实依据（原始询盘保留）', 'Dasar verifikasi (permintaan asli tetap disimpan)')}</span>
                    <input
                      minLength={4}
                      maxLength={500}
                      required
                      value={qualify}
                      onChange={e => {
                        setQualify(e.target.value);
                        setDirty(true);
                      }}
                    />
                  </label>
                  <button className="btn" disabled={busy}>
                    {tr('确认范围', 'Konfirmasi lingkup')}
                  </button>
                </form>
              </details>
            )}
          </>
        )}
        {pane === 'orders' && (
          <section className="wl-section">
            {l.customer_id ? (
              <>
                <p>{data.customers.find((c: Row) => c.id === l.customer_id)?.name || l.customer_id}</p>
                {application && (
                  <a className="btn" href="/?page=distribution&view=stores" target="_blank" rel="noreferrer">
                    {tr('前往商家店铺管理账号', 'Kelola akun di Toko mitra')}
                  </a>
                )}
                <button className="btn primary" disabled={busy} onClick={() => void onOrder(l)}>
                  {application ? tr('查看分销订单', 'Lihat pesanan mitra') : tr('创建线下出库申请', 'Buat pesanan grosir')}
                </button>
                <p className="wh-copy">
                  {tr('订单仍需选择系统 SKU、核实数量与 IDR 报价。', 'Pilih SKU sistem, verifikasi jumlah dan harga IDR.')}
                </p>
              </>
            ) : !reviewer ? (
              <p>
                {tr(
                  '请先核实达人账号、电话和收货资料，交管理员审核。',
                  'Verifikasi akun, kontak dan alamat sebelum ditinjau administrator.'
                )}
              </p>
            ) : (
              <form
                onSubmit={e => {
                  e.preventDefault();
                  void save('convert', { customerId: customer, identityConfirmed: identity, reason: conversion });
                }}
              >
                {block && <p className="wl-hint">{block}</p>}
                <label className="wh-field">
                  <span>{tr('客户建档方式', 'Pembuatan pelanggan')}</span>
                  <select
                    value={customer}
                    onChange={e => {
                      setCustomer(e.target.value);
                      setDirty(true);
                    }}
                  >
                    <option value="">{tr('用已保存的资料创建新客户', 'Buat pelanggan dari data tersimpan')}</option>
                    {data.customers
                      .filter((c: Row) => c.sales_user_id === l.owner_id)
                      .map((c: Row) => (
                        <option key={c.id} value={c.id}>
                          {c.name} · {c.phone} · {c.city}
                        </option>
                      ))}
                  </select>
                </label>
                {!customer && missing.length > 0 && (
                  <p className="wh-warning">
                    {tr('请先在「跟进」补齐并保存以下资料', 'Lengkapi dan simpan data di bagian tindak lanjut')} ·{' '}
                    {missing.join(language === 'id' ? ', ' : '、')}{' '}
                    <button
                      className="wl-reset"
                      type="button"
                      onClick={() => {
                        setEditProfile(true);
                        setPane('follow');
                      }}
                    >
                      {tr('补充资料', 'Lengkapi data')}
                    </button>
                  </p>
                )}
                <label className="wh-field">
                  <span>
                    {application
                      ? tr('审核依据或未通过原因', 'Dasar keputusan atau alasan penolakan')
                      : tr('客户身份核对依据', 'Dasar verifikasi identitas')}
                  </span>
                  <input
                    required
                    minLength={4}
                    maxLength={500}
                    value={conversion}
                    onChange={e => {
                      setConversion(e.target.value);
                      setDirty(true);
                    }}
                  />
                </label>
                <label className="wl-check">
                  <input
                    type="checkbox"
                    required
                    checked={identity}
                    onChange={e => {
                      setIdentity(e.target.checked);
                      setDirty(true);
                    }}
                  />
                  {tr('已核对客户身份、销售归属及收货资料', 'Identitas, penanggung jawab dan alamat telah diverifikasi')}
                </label>
                <button className="btn primary" disabled={busy || !!block || (!customer && missing.length > 0)}>
                  {application
                    ? tr('审核通过并关联客户', 'Setujui dan tautkan pelanggan')
                    : tr(customer ? '关联已有客户' : '确认转客户', customer ? 'Tautkan pelanggan' : 'Konversi ke pelanggan')}
                </button>
                {application && (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || l.status === 'closed' || conversion.trim().length < 4}
                    onClick={() => void save('rejectApplication', { reason: conversion })}
                  >
                    {tr('审核不通过', 'Tolak pendaftaran')}
                  </button>
                )}
              </form>
            )}
            {data.related.length > 0 && (
              <div className="wl-related">
                <strong>{tr('相同联系方式的询盘（需人工核对）', 'Permintaan dengan kontak sama (perlu verifikasi)')}</strong>
                {data.related.map((r: Row) => (
                  <button className="btn" key={r.id} disabled={busy} onClick={() => select(r.id)}>
                    {r.external_id}
                  </button>
                ))}
              </div>
            )}
            {data.orders.map((o: Row) => (
              <div key={o.id} className="wl-order">
                <div>
                  <strong>{o.order_no}</strong>
                  <small>
                    {orderStates[o.status]?.[language === 'id' ? 1 : 0]} · {o.total_qty} pcs · {money(o.total_amount)}
                  </small>
                </div>
                <button className="btn" disabled={busy} onClick={() => void onOpenOrder(o.id)}>
                  {tr('查看发货与回款', 'Lihat pengiriman & pembayaran')}
                </button>
              </div>
            ))}
          </section>
        )}
        {pane === 'history' && (
          <section className="wl-section">
            <CopyText value={l.external_id} label={tr('复制编号', 'Salin nomor')} />
            <ol className="wl-timeline">
              {[...data.events].reverse().map((e: Row, i: number) => (
                <li key={i}>
                  <strong>{language === 'id' ? eventText[e.action] || e.action : e.action}</strong>
                  <small>
                    {language === 'id' && e.actor_name === '网站同步' ? eventText[e.actor_name] : e.actor_name} · {stamp(e.created_at)}
                  </small>
                  <p>{e.detail.note || e.detail.reason || e.detail.externalId || '—'}</p>
                </li>
              ))}
            </ol>
          </section>
        )}
      </fieldset>
    </div>
  );
}
