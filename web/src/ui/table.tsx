import type { ReactNode } from 'react';
import { EmptyState } from '@/shared/components/common/EmptyState';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/components/ui/table';

export function DataTable({ headers, rows }: { headers: string[]; rows: ReactNode[][] }) {
  if (!rows.length) return <EmptyState title="暂无数据" size="compact" />;
  return (
    <div className="table-scroll">
      <Table>
        <TableHeader>
          <TableRow>{headers.map(heading => <TableHead key={heading} scope="col">{heading}</TableHead>)}</TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, rowIndex) => (
            <TableRow key={rowIndex}>{row.map((cell, cellIndex) => <TableCell key={cellIndex}>{cell}</TableCell>)}</TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
