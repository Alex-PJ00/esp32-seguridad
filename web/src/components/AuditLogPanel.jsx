import React, { useMemo, useState } from 'react';
import { Monitor, Smartphone, Cpu, Download, Search, FileText, FileSpreadsheet } from 'lucide-react';

function renderOriginIcon(origen) {
  if (origen === 'mobile') return <Smartphone size={14} />;
  if (origen === 'esp32') return <Cpu size={14} />;
  return <Monitor size={14} />;
}

const TIPO_EXCEL_STYLES = {
  CONFIG: { fill: 'FFE0F2FE', font: 'FF0369A1' },
  AUTH: { fill: 'FFF3E8FF', font: 'FF7E22CE' },
  COMANDO: { fill: 'FFFEF3C7', font: 'FFB45309' },
  ALERTA: { fill: 'FFFEE2E2', font: 'FFB91C1C' },
};

export default function AuditLogPanel({ logs, serverLogsSupported }) {
  const [search, setSearch] = useState('');
  const [tipoFilter, setTipoFilter] = useState('ALL');
  const [origenFilter, setOrigenFilter] = useState('ALL');
  const [exportingXlsx, setExportingXlsx] = useState(false);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((log) => {
      if (tipoFilter !== 'ALL' && log.tipo !== tipoFilter) return false;
      if (origenFilter !== 'ALL' && log.origen !== origenFilter) return false;
      if (!q) return true;
      return (
        (log.accion || '').toLowerCase().includes(q) ||
        (log.detalles || '').toLowerCase().includes(q) ||
        (log.dispositivo || '').toLowerCase().includes(q) ||
        (log.ip || '').toLowerCase().includes(q)
      );
    });
  }, [logs, search, tipoFilter, origenFilter]);

  const exportCsv = () => {
    const headers = ['Fecha y Hora', 'Tipo', 'Acción', 'Detalles', 'Dispositivo', 'Origen', 'IP'];
    const escape = (val) => `"${String(val || '').replace(/"/g, '""')}"`;
    const rows = filteredLogs.map((l) =>
      [l.fechaHora, l.tipo, l.accion, l.detalles, l.dispositivo, l.origen, l.ip]
        .map(escape)
        .join(',')
    );
    const csvBody = [headers.map(escape).join(','), ...rows].join('\r\n');
    // BOM UTF-8 explícito (EF BB BF) para que Excel reconozca tildes, ñ y flechas correctamente
    const blob = new Blob([new Uint8Array([0xef, 0xbb, 0xbf]), csvBody], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bitacora-seguridad-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportExcel = async () => {
    if (filteredLogs.length === 0 || exportingXlsx) return;
    setExportingXlsx(true);
    try {
      const mod = await import('exceljs');
      const ExcelJS = mod.default?.Workbook
        ? mod.default
        : mod.Workbook
          ? mod
          : globalThis.ExcelJS;
      if (!ExcelJS?.Workbook) {
        throw new Error('No se pudo inicializar el generador de Excel');
      }
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'Sistema Seguridad ESP32';
      workbook.created = new Date();

      const sheet = workbook.addWorksheet('Bitácora de Logs', {
        views: [{ state: 'frozen', ySplit: 4 }],
      });

      sheet.columns = [
        { key: 'fechaHora', width: 23 },
        { key: 'tipo', width: 13 },
        { key: 'accion', width: 32 },
        { key: 'detalles', width: 44 },
        { key: 'dispositivo', width: 30 },
        { key: 'origen', width: 12 },
        { key: 'ip', width: 18 },
      ];

      // Título principal
      sheet.mergeCells('A1:G1');
      const titleCell = sheet.getCell('A1');
      titleCell.value = 'BITÁCORA DE LOGS • SISTEMA DE SEGURIDAD ESP32';
      titleCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
      titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
      titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      sheet.getRow(1).height = 30;

      // Subtítulo con fecha de exportación y conteo
      sheet.mergeCells('A2:G2');
      const subCell = sheet.getCell('A2');
      const ahoraStr = new Date().toLocaleString('es-PE', { timeZone: 'America/Lima' });
      subCell.value = `Exportado: ${ahoraStr}   |   Total de registros: ${filteredLogs.length}`;
      subCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF334155' } };
      subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      subCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      sheet.getRow(2).height = 22;

      // Fila vacía separadora
      sheet.getRow(3).height = 8;

      // Cabecera de tabla
      const headerRow = sheet.getRow(4);
      headerRow.values = ['Fecha y Hora', 'Tipo', 'Acción', 'Detalles', 'Dispositivo', 'Origen', 'IP'];
      headerRow.height = 24;
      headerRow.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
        cell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FF334155' } },
          bottom: { style: 'medium', color: { argb: 'FF0284C7' } },
          left: { style: 'thin', color: { argb: 'FF334155' } },
          right: { style: 'thin', color: { argb: 'FF334155' } },
        };
      });
      sheet.getCell('B4').alignment = { vertical: 'middle', horizontal: 'center' };
      sheet.getCell('F4').alignment = { vertical: 'middle', horizontal: 'center' };

      // Filas de datos
      filteredLogs.forEach((log, idx) => {
        const row = sheet.addRow({
          fechaHora: log.fechaHora || '',
          tipo: log.tipo || '',
          accion: log.accion || '',
          detalles: log.detalles || '—',
          dispositivo: log.dispositivo || '',
          origen: log.origen || '',
          ip: log.ip || '—',
        });

        const isEven = idx % 2 === 0;
        const rowBg = isEven ? 'FFFFFFFF' : 'FFF8FAFC';

        row.eachCell((cell, colNumber) => {
          cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };
          cell.alignment = {
            vertical: 'middle',
            horizontal: colNumber === 2 || colNumber === 6 ? 'center' : 'left',
            wrapText: true,
          };
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          };
        });

        // Estilo tipo badge en columna B (Tipo)
        const tipoStyle = TIPO_EXCEL_STYLES[log.tipo];
        if (tipoStyle) {
          const tipoCell = row.getCell(2);
          tipoCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: tipoStyle.fill } };
          tipoCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: tipoStyle.font } };
        }

        // Acción en negrita
        row.getCell(3).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
        // IP en fuente monoespaciada
        row.getCell(7).font = { name: 'Consolas', size: 9, color: { argb: 'FF475569' } };
      });

      sheet.autoFilter = 'A4:G4';

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `bitacora-seguridad-${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExportingXlsx(false);
    }
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          <FileText size={18} />
          Bitácora de Logs y Auditoría
        </h2>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            className="btn-ghost"
            onClick={exportExcel}
            disabled={filteredLogs.length === 0 || exportingXlsx}
          >
            <FileSpreadsheet size={15} />
            {exportingXlsx ? 'Generando...' : 'Exportar Excel (.xlsx)'}
          </button>
          <button className="btn-ghost" onClick={exportCsv} disabled={filteredLogs.length === 0}>
            <Download size={15} />
            Exportar CSV
          </button>
        </div>
      </div>
      <p className="card-sub">
        Registro cronológico de cambios de configuración, accesos, comandos de sirena y alertas por dispositivo (máximo 250 registros recientes en memoria del servidor).
      </p>

      {!serverLogsSupported && (
        <div className="notice-banner">
          El backend remoto aún no expone <code>/api/logs</code>. Mostrando eventos registrados desde esta sesión web. Al redesplegar <code>backend/server.js</code> en Render, verás también los cambios hechos desde la app móvil y otros dispositivos.
        </div>
      )}

      <div className="log-toolbar">
        <div style={{ position: 'relative', flex: 1, minWidth: 220 }}>
          <Search
            size={15}
            style={{
              position: 'absolute',
              left: 11,
              top: '50%',
              transform: 'translateY(-50%)',
              color: '#94a3b8',
            }}
          />
          <input
            className="log-search"
            style={{ width: '100%', paddingLeft: 34 }}
            type="text"
            placeholder="Buscar por acción, detalle, dispositivo o IP..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <select
          className="log-select"
          value={tipoFilter}
          onChange={(e) => setTipoFilter(e.target.value)}
        >
          <option value="ALL">Todos los tipos</option>
          <option value="CONFIG">Configuración</option>
          <option value="AUTH">Accesos (Auth)</option>
          <option value="COMANDO">Comandos</option>
          <option value="ALERTA">Alertas</option>
        </select>

        <select
          className="log-select"
          value={origenFilter}
          onChange={(e) => setOrigenFilter(e.target.value)}
        >
          <option value="ALL">Todos los dispositivos</option>
          <option value="web">Panel Web</option>
          <option value="mobile">App Móvil</option>
          <option value="esp32">ESP32 Central</option>
        </select>
      </div>

      {filteredLogs.length === 0 ? (
        <p className="zone-sub" style={{ padding: '16px 0' }}>
          No hay registros que coincidan con los filtros actuales.
        </p>
      ) : (
        <div className="log-table-wrap">
          <table className="log-table">
            <thead>
              <tr>
                <th>Fecha y Hora</th>
                <th>Tipo</th>
                <th>Acción</th>
                <th>Detalles</th>
                <th>Dispositivo</th>
                <th>IP</th>
              </tr>
            </thead>
            <tbody>
              {filteredLogs.map((log) => (
                <tr key={log.id}>
                  <td style={{ whiteSpace: 'nowrap', color: '#94a3b8' }}>{log.fechaHora}</td>
                  <td>
                    <span className={`badge-tipo badge-${log.tipo}`}>{log.tipo}</span>
                  </td>
                  <td style={{ fontWeight: 600 }}>{log.accion}</td>
                  <td style={{ color: '#cbd5e1' }}>
                    <div>{log.detalles || '—'}</div>
                    {Array.isArray(log.imagenes) && log.imagenes.length > 0 && (
                      <div
                        style={{
                          display: 'flex',
                          gap: 8,
                          marginTop: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        {log.imagenes.map((img, idx) => (
                          <a
                            key={`${img.canal}-${idx}`}
                            href={img.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={`Abrir captura canal ${img.canal} en tamaño completo`}
                            style={{
                              display: 'inline-flex',
                              flexDirection: 'column',
                              textDecoration: 'none',
                              background: '#0b1324',
                              border: '1px solid #334155',
                              borderRadius: 8,
                              overflow: 'hidden',
                              width: 112,
                            }}
                          >
                            <img
                              src={img.url}
                              alt={`Canal ${img.canal}`}
                              style={{
                                width: '100%',
                                height: 68,
                                objectFit: 'cover',
                                display: 'block',
                              }}
                            />
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 600,
                                color: '#38bdf8',
                                textAlign: 'center',
                                padding: '3px 6px',
                              }}
                            >
                              Cam {img.canal}
                            </span>
                          </a>
                        ))}
                      </div>
                    )}
                  </td>
                  <td>
                    <span className="device-cell">
                      {renderOriginIcon(log.origen)}
                      {log.dispositivo}
                    </span>
                  </td>
                  <td style={{ color: '#94a3b8', fontFamily: 'monospace', fontSize: 12 }}>
                    {log.ip || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
