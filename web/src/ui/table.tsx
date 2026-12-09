import type { ReactNode } from 'react';

/** Mirrors the legacy table markup so the existing table CSS keeps applying. */
export function DataTable({ headers, rows }: { headers: string[]; rows: (string | ReactNode)[][] }) {
  if (!rows.length) return <p className="muted">暂无数据</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>{headers.map(heading => <th key={heading} scope="col">{heading}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
