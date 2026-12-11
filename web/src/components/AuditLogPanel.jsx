import React, { useMemo, useState } from 'react';
import { Monitor, Smartphone, Cpu, Download, Search, FileText } from 'lucide-react';

function renderOriginIcon(origen) {
  if (origen === 'mobile') return <Smartphone size={14} />;
  if (origen === 'esp32') return <Cpu size={14} />;
  return <Monitor size={14} />;
}

export default function AuditLogPanel({ logs, serverLogsSupported }) {
  const [search, setSearch] = useState('');
  const [tipoFilter, setTipoFilter] = useState('ALL');
  const [origenFilter, setOrigenFilter] = useState('ALL');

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
    const headers = ['Fecha/Hora', 'Tipo', 'Acción', 'Detalles', 'Dispositivo', 'Origen', 'IP'];
    const escape = (val) => `"${String(val || '').replace(/"/g, '""')}"`;
    const rows = filteredLogs.map((l) =>
      [l.fechaHora, l.tipo, l.accion, l.detalles, l.dispositivo, l.origen, l.ip]
        .map(escape)
        .join(',')
    );
    const csv = [headers.map(escape).join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bitacora-seguridad-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          <FileText size={18} />
          Bitácora de Logs y Auditoría
        </h2>
        <button className="btn-ghost" onClick={exportCsv} disabled={filteredLogs.length === 0}>
          <Download size={15} />
          Exportar CSV
        </button>
      </div>
      <p className="card-sub">
        Registro cronológico de cambios de configuración, accesos, comandos de sirena y alertas por dispositivo.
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
                  <td style={{ color: '#cbd5e1' }}>{log.detalles || '—'}</td>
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
