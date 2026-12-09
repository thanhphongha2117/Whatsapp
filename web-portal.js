// web-portal.js
// Cổng Tra cứu Dữ liệu Vận hành & Nước thải Sao Sáng Bắc Ninh (Web Portal & Mobile Web)
// Chạy bằng Node.js tiêu chuẩn (Zero External Dependencies)

import http from 'node:http';
import url from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import config from './src/config.js';
import { executeQuery, parseQueryText } from './src/query.js';
import { readExcelForReport } from './src/excel.js';
import { cleanCompanyName, formatNumber, isSepticWaste } from './src/reporter.js';
import { normalizePlate } from './src/formatters.js';

const PORT = process.env.PORT || 3000;
const PASSCODE = (config.TELEGRAM_PASSCODE || 'kt2026').trim();

/**
 * Trả về giao diện Web HTML responsive hoàn chỉnh
 */
function getHtmlContent() {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <title>Theo Dõi Nước Thải Về</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    :root {
      --primary: #0f766e;
      --primary-hover: #115e59;
      --primary-light: #ccfbf1;
      --accent: #0284c7;
      --bg: #f8fafc;
      --card-bg: #ffffff;
      --text: #0f172a;
      --text-muted: #64748b;
      --border: #e2e8f0;
      --tanker-bg: #f1f5f9;
      --success: #16a34a;
      --warning: #ea580c;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Inter', system-ui, -apple-system, sans-serif;
      background-color: var(--bg);
      color: var(--text);
      line-height: 1.5;
      padding-bottom: 40px;
    }
    header {
      background: linear-gradient(135deg, #0f766e 0%, #134e4a 100%);
      color: #ffffff;
      padding: 20px 16px;
      text-align: center;
      box-shadow: 0 4px 12px rgba(15, 118, 110, 0.15);
    }
    .header-title {
      font-size: 1.25rem;
      font-weight: 700;
      letter-spacing: -0.02em;
      text-transform: uppercase;
      margin-bottom: 0;
    }
    .header-sub {
      font-size: 0.85rem;
      color: #99f6e4;
      font-weight: 500;
    }
    .container {
      max-width: 900px;
      margin: 0 auto;
      padding: 16px;
    }
    
    /* Nội dung chính */
    #main-content { display: block; }

    /* Quick Buttons */
    .quick-actions {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 10px;
      margin-bottom: 16px;
    }
    @media (min-width: 640px) {
      .quick-actions { grid-template-columns: repeat(4, 1fr); }
    }
    .btn-action {
      background: var(--card-bg);
      border: 1.5px solid var(--border);
      color: var(--text);
      padding: 14px 10px;
      border-radius: 12px;
      font-size: 0.95rem;
      font-weight: 600;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      transition: all 0.2s ease;
      box-shadow: 0 2px 4px rgba(0,0,0,0.02);
    }
    .btn-action:hover, .btn-action.active {
      background: var(--primary);
      color: #ffffff;
      border-color: var(--primary);
      transform: translateY(-1px);
      box-shadow: 0 4px 10px rgba(15, 118, 110, 0.2);
    }
    .btn-action.download-btn {
      background: #f0fdf4;
      border-color: #86efac;
      color: #166534;
    }
    .btn-action.download-btn:hover {
      background: #16a34a;
      color: white;
      border-color: #16a34a;
    }

    /* Thanh tìm kiếm */
    .search-box {
      background: var(--card-bg);
      border-radius: 14px;
      padding: 8px 12px;
      display: flex;
      gap: 8px;
      align-items: center;
      border: 1.5px solid var(--border);
      margin-bottom: 16px;
      box-shadow: 0 2px 6px rgba(0,0,0,0.03);
    }
    .search-box input {
      flex: 1;
      border: none;
      outline: none;
      font-size: 0.95rem;
      padding: 6px;
      color: var(--text);
    }
    .btn-search {
      background: var(--primary);
      color: white;
      border: none;
      padding: 8px 16px;
      border-radius: 8px;
      font-weight: 600;
      font-size: 0.9rem;
      cursor: pointer;
    }
    .btn-search:hover { background: var(--primary-hover); }

    /* Thẻ chỉ số tổng hợp (Cards) */
    .stat-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 12px;
      margin-bottom: 16px;
    }
    @media (min-width: 640px) {
      .stat-grid { grid-template-columns: repeat(4, 1fr); }
    }
    .stat-card {
      background: var(--card-bg);
      border-radius: 12px;
      padding: 14px 16px;
      border: 1px solid var(--border);
      box-shadow: 0 2px 5px rgba(0,0,0,0.02);
    }
    .stat-label {
      font-size: 0.8rem;
      font-weight: 500;
      color: var(--text-muted);
      margin-bottom: 4px;
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .stat-value {
      font-size: 1.35rem;
      font-weight: 700;
      color: var(--primary);
      line-height: 1.2;
    }
    .stat-sub {
      font-size: 0.75rem;
      color: var(--text-muted);
      margin-top: 2px;
    }

    /* Thống kê 4 xe bồn */
    .tanker-panel {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 14px 16px;
      margin-bottom: 16px;
      box-shadow: 0 2px 5px rgba(0,0,0,0.02);
    }
    .tanker-title {
      font-size: 0.88rem;
      font-weight: 700;
      color: var(--text);
      margin-bottom: 10px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .tanker-chips {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 8px;
    }
    @media (min-width: 640px) {
      .tanker-chips { grid-template-columns: repeat(4, 1fr); }
    }
    .tanker-chip {
      background: var(--tanker-bg);
      padding: 8px 12px;
      border-radius: 10px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.85rem;
      font-weight: 600;
    }
    .tanker-chip .badge {
      background: var(--primary);
      color: white;
      padding: 2px 8px;
      border-radius: 12px;
      font-size: 0.75rem;
      font-weight: 700;
    }

    /* Bảng chi tiết chuyến xe */
    .table-card {
      background: var(--card-bg);
      border-radius: 14px;
      border: 1px solid var(--border);
      overflow: hidden;
      box-shadow: 0 2px 8px rgba(0,0,0,0.03);
    }
    .table-header {
      padding: 14px 16px;
      background: #fafafa;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }
    .table-header h3 {
      font-size: 0.95rem;
      font-weight: 700;
      color: var(--text);
    }
    .table-header .time-range {
      font-size: 0.8rem;
      color: var(--text-muted);
      font-weight: 500;
    }
    .table-responsive {
      overflow-x: auto;
      max-height: 520px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      text-align: left;
      font-size: 0.88rem;
    }
    th {
      background: #f8fafc;
      padding: 10px 12px;
      font-weight: 600;
      color: var(--text-muted);
      border-bottom: 1px solid var(--border);
      white-space: nowrap;
      position: sticky;
      top: 0;
      z-index: 1;
    }
    td {
      padding: 10px 12px;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }
    tr:last-child td { border-bottom: none; }
    tr:hover { background-color: #f8fafc; }
    .badge-septic {
      background: #fef3c7;
      color: #b45309;
      padding: 2px 6px;
      border-radius: 4px;
      font-size: 0.72rem;
      font-weight: 600;
      margin-left: 4px;
    }
    .badge-plate {
      background: #e0f2fe;
      color: #0369a1;
      padding: 2px 6px;
      border-radius: 6px;
      font-size: 0.75rem;
      font-weight: 600;
    }
    .loading-spinner {
      text-align: center;
      padding: 30px;
      color: var(--text-muted);
      font-size: 0.9rem;
    }
    .empty-state {
      text-align: center;
      padding: 36px 16px;
      color: var(--text-muted);
      font-size: 0.9rem;
    }
    footer {
      text-align: center;
      font-size: 0.78rem;
      color: var(--text-muted);
      margin-top: 24px;
    }
  </style>
</head>
<body>

  <header>
    <div class="header-title">THEO DÕI NƯỚC THẢI VỀ</div>
  </header>

  <div class="container">

    <!-- Nội dung tra cứu -->
    <div id="main-content">
      
      <!-- 4 Nút chức năng nhanh -->
      <div class="quick-actions">
        <button class="btn-action active" id="btn-24h" onclick="fetchData('24h qua', this)">
          📊 24h qua
        </button>
        <button class="btn-action" id="btn-7d" onclick="fetchData('7 ngày qua', this)">
          📊 7 ngày qua
        </button>
        <button class="btn-action" id="btn-30d" onclick="fetchData('30 ngày qua', this)">
          📊 30 ngày qua
        </button>
        <button class="btn-action download-btn" onclick="downloadExcel()">
          📥 Tải file Excel
        </button>
      </div>

      <!-- Ô tìm kiếm tự nhiên -->
      <div class="search-box">
        <input type="text" id="custom-query" placeholder="Tìm theo xe, ca, ngày (VD: hôm nay xe 09228, ca sáng...)" onkeypress="if(event.key==='Enter') executeCustomSearch()">
        <button class="btn-search" onclick="executeCustomSearch()">Tra cứu</button>
      </div>

      <!-- Khung chỉ số Dashboard (Thứ tự: Nước thải khác, Nước bể phốt, Tổng nước thải, Số chuyến xe) -->
      <div class="stat-grid">
        <div class="stat-card">
          <div class="stat-label">🏭 Nước thải khác</div>
          <div class="stat-value" id="val-other-m3">0.0 <span style="font-size: 0.85rem; font-weight: 500;">m³</span></div>
          <div class="stat-sub" id="sub-other">0.0 m³/ngày</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">🚽 Nước bể phốt</div>
          <div class="stat-value" id="val-septic-m3">0.0 <span style="font-size: 0.85rem; font-weight: 500;">m³</span></div>
          <div class="stat-sub" id="sub-septic">0.0 m³/ngày</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">💧 Tổng nước thải</div>
          <div class="stat-value" id="val-total-m3">0.0 <span style="font-size: 0.85rem; font-weight: 500;">m³</span></div>
          <div class="stat-sub" id="sub-total">0.0 m³/ngày</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">🚛 Số chuyến xe</div>
          <div class="stat-value" id="val-total-trips">0 <span style="font-size: 0.85rem; font-weight: 500;">chuyến</span></div>
          <div class="stat-sub" id="sub-trips">0.0 chuyến/ngày</div>
        </div>
      </div>

      <!-- Thống kê 4 xe bồn Sao Sáng -->
      <div class="tanker-panel">
        <div class="tanker-title">🚛 Đội xe bồn Sao Sáng Bắc Ninh:</div>
        <div class="tanker-chips">
          <div class="tanker-chip">
            <span>Xe 04155</span>
            <span class="badge" id="tanker-04155">0</span>
          </div>
          <div class="tanker-chip">
            <span>Xe 09755</span>
            <span class="badge" id="tanker-09755">0</span>
          </div>
          <div class="tanker-chip">
            <span>Xe 09228</span>
            <span class="badge" id="tanker-09228">0</span>
          </div>
          <div class="tanker-chip">
            <span>Xe 12650</span>
            <span class="badge" id="tanker-12650">0</span>
          </div>
        </div>
      </div>

      <!-- Bảng danh sách chuyến xe -->
      <div class="table-card">
        <div class="table-header">
          <h3 id="table-title">Danh sách chuyến xe</h3>
          <div class="time-range" id="table-range">Đang cập nhật...</div>
        </div>
        <div class="table-responsive">
          <div id="loading" class="loading-spinner">⏳ Đang tải dữ liệu từ máy chủ...</div>
          <table id="data-table" style="display: none;">
            <thead>
              <tr>
                <th>Ngày</th>
                <th>Giờ</th>
                <th>Chủ nguồn thải / Công ty</th>
                <th>Biển số xe</th>
                <th style="text-align: right;">Khối lượng (kg)</th>
                <th>Loại / Ghi chú</th>
              </tr>
            </thead>
            <tbody id="table-body">
              <!-- Render tự động -->
            </tbody>
          </table>
          <div id="empty-state" class="empty-state" style="display: none;">
            Không phát sinh chuyến xe nào trong khoảng thời gian này.
          </div>
        </div>
      </div>

    </div>

    <footer>
      Hệ thống Tự động hóa & Đối soát Dữ liệu Sao Sáng Bắc Ninh • 2026<br>
      Dữ liệu được cập nhật tự động liên tục từ WhatsApp
    </footer>

  </div>

  <script>
    async function fetchData(queryText, btnEl = null) {
      if (btnEl) {
        document.querySelectorAll('.btn-action').forEach(b => b.classList.remove('active'));
        btnEl.classList.add('active');
      }

      document.getElementById('loading').style.display = 'block';
      document.getElementById('data-table').style.display = 'none';
      document.getElementById('empty-state').style.display = 'none';

      try {
        const res = await fetch('/api/query?q=' + encodeURIComponent(queryText));
        const result = await res.json();
        renderData(result);
      } catch (err) {
        console.error('Lỗi nạp dữ liệu:', err);
        document.getElementById('loading').innerText = '❌ Không thể nạp dữ liệu từ máy chủ.';
      }
    }

    function renderData(result) {
      document.getElementById('loading').style.display = 'none';

      // Cập nhật Header
      document.getElementById('table-title').innerText = result.title || 'Kết quả tra cứu';
      document.getElementById('table-range').innerText = result.timeHeader || '';

      // Chỉ số Dashboard (4 mục: Nước thải khác, Nước bể phốt, Tổng nước thải, Số chuyến xe)
      const s = result.summary || {};
      const days = Math.max(1, s.days || 1);

      // Định dạng m³ với 1 số sau dấu phẩy (theo chuẩn ví dụ 312.3m3 20.3m3/ngày)
      const formatM3 = (kg) => (Math.max(0, kg || 0) / 1000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      const formatAvgM3 = (kg) => (Math.max(0, kg || 0) / (1000 * days)).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

      // 1. Nước thải khác
      const otherKg = s.otherWeight || 0;
      document.getElementById('val-other-m3').innerHTML = formatM3(otherKg) + ' <span style="font-size:0.85rem;font-weight:500;">m³</span>';
      document.getElementById('sub-other').innerText = formatAvgM3(otherKg) + ' m³/ngày (' + (s.otherTrips || 0) + ' chuyến)';

      // 2. Nước bể phốt
      const septicKg = s.septicWeight || 0;
      document.getElementById('val-septic-m3').innerHTML = formatM3(septicKg) + ' <span style="font-size:0.85rem;font-weight:500;">m³</span>';
      document.getElementById('sub-septic').innerText = formatAvgM3(septicKg) + ' m³/ngày (' + (s.septicTrips || 0) + ' chuyến)';

      // 3. Tổng nước thải
      const totalKg = s.totalWaterWaste || 0;
      document.getElementById('val-total-m3').innerHTML = formatM3(totalKg) + ' <span style="font-size:0.85rem;font-weight:500;">m³</span>';
      document.getElementById('sub-total').innerText = formatAvgM3(totalKg) + ' m³/ngày';

      // 4. Số chuyến xe
      const trips = s.totalTrips || 0;
      const avgTrips = (trips / days).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      document.getElementById('val-total-trips').innerHTML = trips + ' <span style="font-size:0.85rem;font-weight:500;">chuyến</span>';
      document.getElementById('sub-trips').innerText = avgTrips + ' chuyến/ngày';

      // 4 Xe bồn
      const tc = s.tankerCounts || {};
      document.getElementById('tanker-04155').innerText = (tc['04155'] || 0) + ' chuyến';
      document.getElementById('tanker-09755').innerText = (tc['09755'] || 0) + ' chuyến';
      document.getElementById('tanker-09228').innerText = (tc['09228'] || 0) + ' chuyến';
      document.getElementById('tanker-12650').innerText = (tc['12650'] || 0) + ' chuyến';

      // Bảng chi tiết
      const entries = result.entries || [];
      const tbody = document.getElementById('table-body');
      tbody.innerHTML = '';

      if (entries.length === 0) {
        document.getElementById('empty-state').style.display = 'block';
        return;
      }

      document.getElementById('data-table').style.display = 'table';

      function formatDisplayPlate(p) {
        if (!p) return '-';
        let s = String(p).trim().toUpperCase().replace(/\./g, '').replace(/[–—_]/g, '-').replace(/\s+/g, '');
        s = s.replace(/^(\d{2})-([A-Z]{1,2})/, '$1$2');
        const m = s.match(/^(\d{2}[A-Z]{1,2})-?(\d{4,5})$/);
        if (m) return m[1] + '-' + m[2];
        const mMoto = s.match(/^(\d{2}[A-Z]\d)-?(\d{4,5})$/);
        if (mMoto) return mMoto[1] + '-' + mMoto[2];
        return p;
      }

      entries.forEach(e => {
        const tr = document.createElement('tr');
        const septicBadge = e.isSeptic ? '<span class="badge-septic">Bể phốt</span>' : '';
        const cleanP = formatDisplayPlate(e.plateNumber);
        const plateBadge = cleanP !== '-' ? '<span class="badge-plate">' + cleanP + '</span>' : '-';
        tr.innerHTML = 
          '<td><strong>' + (e.date || '-') + '</strong></td>' +
          '<td>' + (e.time || '-') + '</td>' +
          '<td><strong>' + (e.source || '-') + '</strong></td>' +
          '<td>' + plateBadge + '</td>' +
          '<td style="text-align: right; font-weight: 700; color: var(--primary);">' + (e.waterWeight || 0).toLocaleString('vi-VN') + '</td>' +
          '<td>' + (e.wasteName || '-') + septicBadge + '</td>';
        tbody.appendChild(tr);
      });
    }

    function executeCustomSearch() {
      const q = document.getElementById('custom-query').value.trim();
      if (!q) return;
      document.querySelectorAll('.btn-action').forEach(b => b.classList.remove('active'));
      fetchData(q);
    }

    function downloadExcel() {
      window.location.href = '/api/download-excel';
    }

    // Tự động tải dữ liệu 24h qua khi mở trang
    fetchData('24h qua', document.getElementById('btn-24h'));
  </script>
</body>
</html>`;
}

/**
 * Xử lý yêu cầu HTTP API và Router
 */
const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;
  const query = Object.fromEntries(parsedUrl.searchParams.entries());

  // Cho phép CORS & Nhúng iFrame trên website công ty
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Security-Policy', "frame-ancestors *");

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // 1. Tuyến đường trang chủ: Giao diện Web
  if (pathname === '/' || pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(getHtmlContent());
    return;
  }

  // 2. Tuyến đường xác thực Passcode (luôn cho phép): GET /api/verify
  if (pathname === '/api/verify') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, message: 'Xác thực thành công' }));
    return;
  }

  // 3. Tuyến đường tra cứu dữ liệu: GET /api/query?q=...
  if (pathname === '/api/query') {
    const queryText = (query.q || '24h qua').trim();
    const excelPath = config.EXCEL_PATH;

    try {
      const now = new Date();
      const parsed = parseQueryText(queryText, now);

      let reportData = { entries: [], totalWaterWaste: 0, totalTrips: 0 };
      if (parsed.startDate && parsed.endDate) {
        reportData = await readExcelForReport(excelPath, parsed.startDate, parsed.endDate);
      } else {
        reportData = await readExcelForReport(excelPath);
      }

      let entries = reportData.entries || [];

      // Lọc theo biển số nếu có
      if (parsed.plateFilter) {
        entries = entries.filter((e) => {
          const cleanPlate = (e.plateNumber || '').replace(/[^0-9]/g, '');
          return cleanPlate.includes(parsed.plateFilter);
        });
      }

      // Lọc theo khối lượng nếu có
      if (parsed.weightFilter) {
        const wf = parsed.weightFilter;
        const isMatch = (w) => {
          if (typeof wf === 'number') return w === wf || Math.abs(w - wf) <= 20;
          if (wf.type === 'exact') return w === wf.exact || Math.abs(w - wf.exact) <= 20;
          return w >= wf.min && w <= wf.max;
        };
        entries = entries.filter((e) => isMatch(e.waterWeight));
      }

      // Tính toán chỉ số tổng hợp
      let totalWaterWaste = 0;
      let septicWeight = 0;
      let septicTrips = 0;
      let otherWeight = 0;
      let otherTrips = 0;

      const tankerCodes = ['04155', '09755', '09228', '12650'];
      const tankerCounts = { '04155': 0, '09755': 0, '09228': 0, '12650': 0 };

      const formattedEntries = entries.map((item) => {
        totalWaterWaste += item.waterWeight;
        const septic = isSepticWaste(item.wasteName, item.note);
        if (septic) {
          septicWeight += item.waterWeight;
          septicTrips++;
        } else {
          otherWeight += item.waterWeight;
          otherTrips++;
        }

        const p = (item.plateNumber || '').replace(/[^0-9]/g, '');
        for (const code of tankerCodes) {
          if (p.includes(code)) tankerCounts[code]++;
        }

        let displaySource = cleanCompanyName(item.source);
        if (/sao\s*sáng|sao\s*sang/i.test(displaySource) || !item.source) {
          const n = String(item.note || '').toLowerCase();
          if (/sevt/i.test(n)) displaySource = 'Samsung SEVT';
          else if (/cayi/i.test(n)) displaySource = 'Công ty TNHH Cayi';
          else if (/rftech/i.test(n)) displaySource = 'Công ty TNHH RFTech';
          else if (/jang\s*won|jw/i.test(n)) displaySource = 'Công ty TNHH Jang Won Tech Vina';
          else if (/hongxiang/i.test(n)) displaySource = 'CÔNG TY TNHH HONGXIANG PRECISION MOULD';
          else if (/minh\s*bắc|minh\s*bac/i.test(n)) displaySource = 'Công ty TNHH Điện tử Minh Bắc';
        }

        return {
          date: item.date,
          time: item.time,
          source: displaySource,
          plateNumber: normalizePlate(item.plateNumber),
          waterWeight: item.waterWeight,
          wasteName: item.wasteName,
          note: item.note,
          isSeptic: septic,
        };
      });

      // Xác định số ngày của khoảng truy vấn để tính bình quân ngày
      let days = 1;
      if (parsed.rangeDays && parsed.rangeDays > 0) {
        days = parsed.rangeDays;
      } else if (parsed.startDate && parsed.endDate) {
        const diffMs = Math.abs(parsed.endDate.getTime() - parsed.startDate.getTime());
        days = Math.max(1, Math.round(diffMs / (24 * 60 * 60 * 1000)));
      }

      // Lấy câu trả lời phân tích định dạng văn bản
      const textAnswer = await executeQuery(queryText, excelPath, now);

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          query: queryText,
          title: `Kết quả: ${queryText}`,
          timeHeader: parsed.timeHeader || `Khoảng thời gian: ${parsed.dateStr || 'Toàn bộ'}`,
          textAnswer,
          summary: {
            days,
            totalWaterWaste,
            totalTrips: entries.length,
            septicWeight,
            septicTrips,
            otherWeight,
            otherTrips,
            tankerCounts,
          },
          entries: formattedEntries,
        })
      );
    } catch (err) {
      console.error('Lỗi API Query:', err);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  // 4. Tuyến đường tải file Excel: GET /api/download-excel
  if (pathname === '/api/download-excel') {
    const filePath = config.EXCEL_PATH;
    if (!fs.existsSync(filePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Chưa tìm thấy file Excel dữ liệu trên hệ thống.');
      return;
    }

    try {
      const stat = fs.statSync(filePath);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="Theo_doi_nuoc_thai_ve.xlsx"',
        'Content-Length': stat.size,
      });
      const readStream = fs.createReadStream(filePath);
      readStream.pipe(res);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Lỗi đọc file: ' + e.message);
    }
    return;
  }

  // Tuyến đường mặc định 404
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Không tìm thấy trang yêu cầu.');
});

// Xử lý lỗi kết nối từ client / tunnel để server không bao giờ bị dừng
server.on('clientError', (err, socket) => {
  if (err.code === 'ECONNRESET' || !socket.writable) return;
  socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

process.on('uncaughtException', (err) => {
  console.error('[WebPortal UncaughtException]', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[WebPortal UnhandledRejection]', reason);
});

// Khởi động Web Server
server.listen(PORT, '0.0.0.0', () => {
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║   🌐 CỔNG THÔNG TIN DỮ LIỆU NƯỚC THẢI SAO SÁNG BẮC NINH (WEB PORTAL) ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');
  console.log(`⏰ Khởi động lúc : ${new Date().toLocaleString('vi-VN')}`);
  console.log(`💻 Mở trên máy tính này : http://localhost:${PORT}`);
  console.log(`📱 Mở trên điện thoại   : http://192.168.1.48:${PORT}`);
  console.log('🔓 Chế độ truy cập     : Công khai trực tiếp (Không cần mật khẩu)');
  console.log('══════════════════════════════════════════════════════════════════════');
});
