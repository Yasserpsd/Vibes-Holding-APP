import { api, type ProjectFollowUpReport } from '../api';
import { formatLooseDate, formatNumber } from '../format';
import { DataTable, useLoad } from '../ui';

/**
 * M344 «هل تواصلت مع صاحب المشروع؟»: what members answered a week after unlocking a project from the app — the real
 * count of the partnerships that started in the app. Totals and the count per project; no member is named here.
 * A failed read draws nothing: the projects list below must never wait on these numbers.
 */
type Row = ProjectFollowUpReport['projects'][number];

function Tile({ label, value }: { label: string; value: number }) {
  return (
    <button type="button" className="stat-tile" disabled>
      <span className="tile-label">{label}</span>
      <b>{formatNumber(value)}</b>
    </button>
  );
}

export function ProjectsFollowUp() {
  const report = useLoad(() => api.projectsFollowUp(), []);
  const data = report.data;
  if (!data) return null;
  return (
    <section className="card">
      <h3>التواصل بعد فتح المشاريع</h3>
      <p className="muted">
        بعد أسبوع من فتح العضو مشروعًا من التطبيق يصله سؤال واحد: «هل تواصلت مع صاحب المشروع؟». الإجابات تراها الإدارة فقط.
        {data.liveAt ? ` العدّ يبدأ من ${formatLooseDate(data.liveAt)}، والمشاريع المفتوحة قبل هذا التاريخ لا يُسأل عنها.` : ''}
      </p>
      <div className="stat-row">
        <Tile label="مشاريع فُتحت من التطبيق" value={data.unlocks} />
        <Tile label="وصلهم السؤال" value={data.asked} />
        <Tile label="نعم، تواصلوا" value={data.yes} />
        <Tile label="ليس بعد" value={data.notYet} />
        <Tile label="لم يتواصلوا" value={data.no} />
        <Tile label="بانتظار الإجابة" value={data.waiting} />
        <Tile label="لم يجيبوا" value={data.unanswered} />
      </div>
      {data.projects.length > 0 ? (
        <details>
          <summary>الإجابات حسب المشروع</summary>
          <DataTable<Row>
            caption="الإجابات حسب المشروع"
            rows={data.projects}
            rowKey={(row) => row.projectId}
            columns={[
              { key: 'project', label: 'المشروع', cell: (row) => <strong data-content="" dir="auto">{row.title || `#${row.projectId}`}</strong> },
              { key: 'asked', label: 'وصلهم السؤال', num: true, cell: (row) => formatNumber(row.asked) },
              { key: 'yes', label: 'نعم، تواصلوا', num: true, cell: (row) => formatNumber(row.yes) },
              { key: 'notYet', label: 'ليس بعد', num: true, cell: (row) => formatNumber(row.notYet) },
              { key: 'no', label: 'لم يتواصلوا', num: true, cell: (row) => formatNumber(row.no) },
            ]}
          />
        </details>
      ) : null}
    </section>
  );
}
