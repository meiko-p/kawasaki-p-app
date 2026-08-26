import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../supabaseClient.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';

import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Divider,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Pagination,
  Paper,
  Select,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';

import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';
import meikoLogo from '../../assets/meiko-logo.png';

const PRODUCT_TYPE_LABELS = {
  ENGINE: '小型エンジン',
  OM: 'O/M',
  OTHER: 'その他',
};

const PRICE_CHANGE_ROWS_PER_PAGE = 12;
const PAGE_SIZE_OPTIONS = [25, 50, 100];

function productTypeLabel(value) {
  return PRODUCT_TYPE_LABELS[value] || String(value || '');
}

function safeNumber(value) {
  const normalized = String(value ?? '')
    .replace(/[０-９]/g, (character) =>
      String.fromCharCode(character.charCodeAt(0) - 0xfee0),
    )
    .replace(/[，,]/g, '')
    .replace(/[^\d.-]/g, '');
  const number = Number(normalized);
  return Number.isFinite(number) ? number : 0;
}

function nonNegativeInteger(value) {
  return Math.max(0, Math.round(safeNumber(value)));
}

function formatMoney(value) {
  return Math.round(safeNumber(value)).toLocaleString('ja-JP');
}

function formatUnitPrice(value) {
  const number = safeNumber(value);
  return number.toLocaleString('ja-JP', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function yen(value) {
  return `${formatMoney(value)}円`;
}

function formatReiwaDate(date = new Date()) {
  const reiwaYear = Math.max(1, date.getFullYear() - 2018);
  return `令和${String(reiwaYear).padStart(2, '0')}年${date.getMonth() + 1}月${date.getDate()}日`;
}

function normalizeSchedule(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function firstDeliveryDate(value) {
  const schedule = normalizeSchedule(value);
  const found = schedule.find((row) => String(row?.date || '').trim() !== '');
  return String(found?.date || '').trim();
}

function formatDeliveryDateJa(value) {
  const raw = String(value || '').trim();
  if (!raw) return '未設定';

  const matched = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!matched) return raw;

  return `${Number(matched[2])}月${Number(matched[3])}日`;
}

function colorSlash(detail) {
  if (!detail) return '';
  const raw = String(detail.colors ?? '').trim();
  const color = raw.match(/\d+(?:\.\d+)?/)?.[0] || raw;
  if (!color) return '';
  return detail.is_double_sided ? `${color}/${color}` : `${color}/0`;
}

function firstDetailByType(details, types) {
  return details.find((detail) => types.includes(String(detail?.detail_type || ''))) || null;
}

function buildSpecification(details) {
  const list = Array.isArray(details) ? details : [];
  if (list.length === 0) return '-';

  const cover = firstDetailByType(list, ['表紙']);
  const body = firstDetailByType(list, ['本文']);
  const combined = firstDetailByType(list, ['表紙＋本文', '指定無し']);
  const representative = cover || body || combined || list[0];
  const parts = [];

  if (representative?.size) parts.push(String(representative.size));

  if (cover) {
    parts.push(`表紙${colorSlash(cover) || '-'}`);
  }

  if (body) {
    const pages = nonNegativeInteger(body.pages);
    parts.push(`本文${pages > 0 ? `${pages}P` : ''}${colorSlash(body) ? ` ${colorSlash(body)}` : ''}`);
  }

  if (!cover && !body && combined) {
    const pages = nonNegativeInteger(combined.pages);
    if (pages > 0) parts.push(`${pages}P`);
    if (colorSlash(combined)) parts.push(colorSlash(combined));
  }

  const binding = String(body?.binding_method || representative?.binding_method || '').trim();
  if (binding) parts.push(binding);

  return parts.filter(Boolean).join(' / ') || '-';
}

function naturalCompare(left, right) {
  return new Intl.Collator('ja-JP', {
    numeric: true,
    sensitivity: 'base',
  }).compare(String(left || ''), String(right || ''));
}

function chunkRows(rows, size) {
  const chunks = [];
  for (let index = 0; index < rows.length; index += size) {
    chunks.push(rows.slice(index, index + size));
  }
  return chunks;
}

function paginate(rows, page, pageSize) {
  const start = Math.max(0, (page - 1) * pageSize);
  return rows.slice(start, start + pageSize);
}

function pageCountFor(rows, pageSize) {
  return Math.max(1, Math.ceil(rows.length / pageSize));
}

function createClientKey(prefix = 'entry') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function PageControls({
  count,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  label,
}) {
  const pageCount = Math.max(1, Math.ceil(count / pageSize));

  return (
    <Stack
      direction={{ xs: 'column', md: 'row' }}
      spacing={1.5}
      alignItems={{ md: 'center' }}
      justifyContent="space-between"
    >
      <Typography variant="body2" color="text.secondary">
        {label}：{count.toLocaleString('ja-JP')}件
      </Typography>

      <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" useFlexGap>
        <FormControl size="small" sx={{ minWidth: 120 }}>
          <InputLabel id={`${label}-page-size-label`}>1頁の件数</InputLabel>
          <Select
            labelId={`${label}-page-size-label`}
            label="1頁の件数"
            value={pageSize}
            onChange={(event) => onPageSizeChange(Number(event.target.value))}
          >
            {PAGE_SIZE_OPTIONS.map((value) => (
              <MenuItem key={value} value={value}>
                {value}件
              </MenuItem>
            ))}
          </Select>
        </FormControl>

        <Pagination
          count={pageCount}
          page={Math.min(page, pageCount)}
          onChange={(_event, value) => onPageChange(value)}
          color="primary"
          showFirstButton
          showLastButton
          size="small"
        />
      </Stack>
    </Stack>
  );
}

function PriceChangePdfPage({ rows, pageNumber, pageCount }) {
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  const blankRows = Array.from(
    { length: Math.max(0, PRICE_CHANGE_ROWS_PER_PAGE - rows.length) },
    (_, index) => index,
  );

  const cellStyle = {
    border: '1px solid #222',
    padding: '1.55mm 0.7mm',
    verticalAlign: 'middle',
    lineHeight: 1.3,
    wordBreak: 'break-word',
  };

  const headers = [
    'No',
    '注文番号',
    '納品日',
    '品番',
    '商品名',
    '商品種類',
    '仕様',
    '数量',
    '単価',
    '金額',
  ];

  return (
    <div
      data-price-change-pdf-page="true"
      style={{
        width: '210mm',
        minHeight: '297mm',
        padding: '13mm 8mm 9mm',
        boxSizing: 'border-box',
        background: '#fff',
        color: '#111',
        fontFamily:
          '"Yu Gothic", "YuGothic", "Hiragino Kaku Gothic ProN", Meiryo, sans-serif',
      }}
    >
      <div
        style={{
          textAlign: 'center',
          fontSize: '17pt',
          fontWeight: 700,
          letterSpacing: '0.38em',
          textDecoration: 'underline',
          textUnderlineOffset: '4px',
        }}
      >
        御 見 積 書
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: '10mm',
          alignItems: 'start',
          marginTop: '7mm',
          marginBottom: '7mm',
        }}
      >
        <div style={{ fontSize: '9pt', lineHeight: 1.55 }}>
          <div style={{ fontWeight: 700 }}>カワサキモータース株式会社</div>
          <div style={{ fontWeight: 700 }}>調達統括部　調達管理部</div>
          <div style={{ fontWeight: 700 }}>調達管理課　御中</div>
          <div style={{ borderBottom: '1px solid #222', marginTop: '2mm', paddingBottom: '1mm' }}>
            価格変更対象について、下記の通り御見積り申し上げます。
          </div>
        </div>

        <div>
          <div style={{ textAlign: 'right', fontSize: '8.5pt', marginBottom: '3mm' }}>
            {formatReiwaDate(new Date())}
          </div>
          <div style={{ textAlign: 'center' }}>
            <img
              src={meikoLogo}
              alt="明光印刷株式会社"
              crossOrigin="anonymous"
              style={{ width: '62mm', maxHeight: '26mm', objectFit: 'contain' }}
            />
          </div>
        </div>
      </div>

      <table
        style={{
          width: '100%',
          borderCollapse: 'collapse',
          tableLayout: 'fixed',
          fontSize: '7.1pt',
        }}
      >
        <colgroup>
          <col style={{ width: '3.5%' }} />
          <col style={{ width: '10.5%' }} />
          <col style={{ width: '8.5%' }} />
          <col style={{ width: '12%' }} />
          <col style={{ width: '10%' }} />
          <col style={{ width: '8%' }} />
          <col style={{ width: '21.5%' }} />
          <col style={{ width: '7%' }} />
          <col style={{ width: '8.5%' }} />
          <col style={{ width: '10.5%' }} />
        </colgroup>
        <thead>
          <tr style={{ background: '#f0f0f0' }}>
            {headers.map((label) => (
              <th key={label} style={{ ...cellStyle, textAlign: 'center', fontWeight: 700 }}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={row.id} style={{ minHeight: '10mm' }}>
              <td style={{ ...cellStyle, textAlign: 'center' }}>
                {(pageNumber - 1) * PRICE_CHANGE_ROWS_PER_PAGE + index + 1}
              </td>
              <td style={cellStyle}>{row.orderNo || '未設定'}</td>
              <td style={{ ...cellStyle, textAlign: 'center' }}>
                {formatDeliveryDateJa(row.deliveryDate)}
              </td>
              <td style={cellStyle}>{row.productCode}</td>
              <td style={cellStyle}>{row.productName || '-'}</td>
              <td style={cellStyle}>{row.productTypeLabel}</td>
              <td style={{ ...cellStyle, fontSize: '6.7pt' }}>{row.specification}</td>
              <td style={{ ...cellStyle, textAlign: 'right' }}>
                {row.quantity.toLocaleString('ja-JP')}
              </td>
              <td style={{ ...cellStyle, textAlign: 'right' }}>
                {formatUnitPrice(row.unitPrice)}
              </td>
              <td style={{ ...cellStyle, textAlign: 'right' }}>
                {formatMoney(row.amount)}
              </td>
            </tr>
          ))}

          {blankRows.map((index) => (
            <tr key={`blank-${index}`} style={{ height: '10mm' }}>
              {Array.from({ length: headers.length }, (_, cellIndex) => (
                <td key={cellIndex} style={cellStyle} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginTop: '4mm',
          fontSize: '8pt',
        }}
      >
        <div>＜消費税別途＞</div>
        <div style={{ fontWeight: 700 }}>この頁の合計：¥{formatMoney(total)}</div>
        <div>
          {pageNumber} / {pageCount}頁
        </div>
      </div>
    </div>
  );
}

export default function Products() {
  const { role } = useAuth();
  const isStaff = role === 'staff' || role === 'admin';

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [rows, setRows] = useState([]);
  const [drafts, setDrafts] = useState({});
  const [changeEntries, setChangeEntries] = useState([]);

  const [masterQuery, setMasterQuery] = useState('');
  const [changeQuery, setChangeQuery] = useState('');
  const [masterPage, setMasterPage] = useState(1);
  const [masterPageSize, setMasterPageSize] = useState(25);
  const [changePage, setChangePage] = useState(1);
  const [changePageSize, setChangePageSize] = useState(25);

  const priceListPdfRef = useRef(null);
  const priceChangePdfRef = useRef(null);

  const clearMessages = useCallback(() => {
    setError('');
    setSuccess('');
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    clearMessages();

    try {
      const { data: productRows, error: productError } = await supabase
        .from('products')
        .select(
          `
            id,
            product_code,
            name,
            product_type,
            unit_price,
            price_quantity,
            initial_unit_price,
            initial_price_quantity,
            price_source_estimate_id,
            price_source_total,
            latest_kawasaki_order_no,
            latest_delivery_factory,
            active,
            plan_registered,
            updated_at
          `,
        )
        .eq('active', true)
        .eq('plan_registered', true)
        .order('product_code', { ascending: true })
        .limit(2000);

      if (productError) throw productError;

      const products = productRows || [];
      const productIds = products.map((row) => row.id);
      let estimateRows = [];

      if (productIds.length > 0) {
        const { data, error: estimateError } = await supabase
          .from('estimates')
          .select(
            'id, product_id, created_at, quote_quantity, quote_unit_price, quote_total_amount, kawasaki_order_no, delivery_factory, delivery_schedule',
          )
          .in('product_id', productIds)
          .order('created_at', { ascending: false })
          .limit(10000);

        if (estimateError) throw estimateError;
        estimateRows = data || [];
      }

      const estimateById = new Map(estimateRows.map((estimate) => [estimate.id, estimate]));
      const latestEstimateByProduct = new Map();
      estimateRows.forEach((estimate) => {
        if (!latestEstimateByProduct.has(estimate.product_id)) {
          latestEstimateByProduct.set(estimate.product_id, estimate);
        }
      });

      const sourceEstimates = products
        .map(
          (product) =>
            estimateById.get(product.price_source_estimate_id) ||
            latestEstimateByProduct.get(product.id) ||
            null,
        )
        .filter(Boolean);
      const sourceEstimateIds = [...new Set(sourceEstimates.map((estimate) => estimate.id))];

      let detailRows = [];
      if (sourceEstimateIds.length > 0) {
        const { data, error: detailError } = await supabase
          .from('estimate_details')
          .select(
            'id, estimate_id, detail_type, size, quantity, pages, colors, is_double_sided, binding_method, created_at',
          )
          .in('estimate_id', sourceEstimateIds)
          .order('created_at', { ascending: true });

        if (detailError) throw detailError;
        detailRows = data || [];
      }

      const detailsByEstimate = new Map();
      detailRows.forEach((detail) => {
        const current = detailsByEstimate.get(detail.estimate_id) || [];
        current.push(detail);
        detailsByEstimate.set(detail.estimate_id, current);
      });

      const enriched = products.map((product) => {
        const sourceEstimate =
          estimateById.get(product.price_source_estimate_id) ||
          latestEstimateByProduct.get(product.id) ||
          null;
        const specification = buildSpecification(
          sourceEstimate ? detailsByEstimate.get(sourceEstimate.id) || [] : [],
        );

        return {
          ...product,
          sourceEstimate,
          specification,
          automaticOrderNo:
            product.latest_kawasaki_order_no || sourceEstimate?.kawasaki_order_no || '',
          automaticDeliveryDate: firstDeliveryDate(sourceEstimate?.delivery_schedule),
        };
      });

      let entryRows = [];
      if (productIds.length > 0) {
        const { data, error: entryError } = await supabase
          .from('product_price_change_entries')
          .select(
            'id, product_id, pdf_selected, order_no, delivery_date, quantity, unit_price, note, sort_order, created_at, updated_at',
          )
          .in('product_id', productIds)
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true });

        if (entryError) throw entryError;
        entryRows = data || [];
      }

      setRows(enriched);
      setDrafts(
        Object.fromEntries(
          enriched.map((row) => [
            row.id,
            {
              unitPrice: row.unit_price ?? '',
              quantity: row.price_quantity ?? '',
            },
          ]),
        ),
      );

      setChangeEntries(
        entryRows.map((entry) => ({
          clientKey: entry.id,
          id: entry.id,
          productId: entry.product_id,
          pdfSelected: Boolean(entry.pdf_selected),
          orderNo: entry.order_no ?? '',
          deliveryDate: entry.delivery_date ?? '',
          quantity: entry.quantity ?? '',
          unitPrice: entry.unit_price ?? '',
          note: entry.note ?? '',
          sortOrder: Number(entry.sort_order || 0),
          isNew: false,
          dirty: false,
        })),
      );
    } catch (loadError) {
      // eslint-disable-next-line no-console
      console.error(loadError);
      setError(
        loadError?.message ||
          '単価・価格変更情報の取得に失敗しました。先に追加SQLを実行してください。',
      );
    } finally {
      setLoading(false);
    }
  }, [clearMessages]);

  useEffect(() => {
    load();
  }, [load]);

  const productMap = useMemo(
    () => new Map(rows.map((row) => [row.id, row])),
    [rows],
  );

  const updateDraft = (productId, patch) => {
    setDrafts((previous) => ({
      ...previous,
      [productId]: {
        ...(previous[productId] || {}),
        ...patch,
      },
    }));
  };

  const updateChangeEntry = (clientKey, patch) => {
    setChangeEntries((previous) =>
      previous.map((entry) =>
        entry.clientKey === clientKey
          ? { ...entry, ...patch, dirty: true }
          : entry,
      ),
    );
  };

  const filteredRows = useMemo(() => {
    const keyword = masterQuery.trim().toLowerCase();
    if (!keyword) return rows;

    return rows.filter((row) =>
      `${row.product_code} ${row.name || ''} ${productTypeLabel(row.product_type)} ${
        row.automaticOrderNo || ''
      } ${row.automaticDeliveryDate || ''} ${row.specification || ''}`
        .toLowerCase()
        .includes(keyword),
    );
  }, [masterQuery, rows]);

  const enrichedChangeEntries = useMemo(
    () =>
      changeEntries
        .map((entry) => ({
          ...entry,
          product: productMap.get(entry.productId) || null,
        }))
        .filter((entry) => entry.product),
    [changeEntries, productMap],
  );

  const filteredChangeEntries = useMemo(() => {
    const keyword = changeQuery.trim().toLowerCase();
    if (!keyword) return enrichedChangeEntries;

    return enrichedChangeEntries.filter((entry) =>
      `${entry.orderNo || ''} ${entry.deliveryDate || ''} ${entry.product?.product_code || ''} ${
        entry.product?.name || ''
      } ${productTypeLabel(entry.product?.product_type)} ${entry.product?.specification || ''} ${
        entry.note || ''
      }`
        .toLowerCase()
        .includes(keyword),
    );
  }, [changeQuery, enrichedChangeEntries]);

  useEffect(() => {
    setMasterPage(1);
  }, [masterQuery, masterPageSize]);

  useEffect(() => {
    setChangePage(1);
  }, [changeQuery, changePageSize]);

  useEffect(() => {
    const maxPage = pageCountFor(filteredRows, masterPageSize);
    if (masterPage > maxPage) setMasterPage(maxPage);
  }, [filteredRows, masterPage, masterPageSize]);

  useEffect(() => {
    const maxPage = pageCountFor(filteredChangeEntries, changePageSize);
    if (changePage > maxPage) setChangePage(maxPage);
  }, [changePage, changePageSize, filteredChangeEntries]);

  const pagedRows = useMemo(
    () => paginate(filteredRows, masterPage, masterPageSize),
    [filteredRows, masterPage, masterPageSize],
  );

  const pagedChangeEntries = useMemo(
    () => paginate(filteredChangeEntries, changePage, changePageSize),
    [changePage, changePageSize, filteredChangeEntries],
  );

  const buildProductUpdatePayload = (row) => {
    const draft = drafts[row.id] || {};
    const unitPriceText = String(draft.unitPrice ?? '').trim();
    const quantityText = String(draft.quantity ?? '').trim();

    return {
      unit_price: unitPriceText === '' ? null : Math.max(0, safeNumber(unitPriceText)),
      price_quantity: quantityText === '' ? null : nonNegativeInteger(quantityText),
    };
  };

  const saveProductRow = async (row) => {
    const { data, error: updateError } = await supabase
      .from('products')
      .update(buildProductUpdatePayload(row))
      .eq('id', row.id)
      .select(
        'id, unit_price, price_quantity, initial_unit_price, initial_price_quantity, updated_at',
      )
      .single();

    if (updateError) throw updateError;
    return data;
  };

  const applySavedProducts = (savedRows) => {
    const savedMap = new Map(savedRows.map((saved) => [saved.id, saved]));

    setRows((previous) =>
      previous.map((row) => {
        const saved = savedMap.get(row.id);
        return saved ? { ...row, ...saved } : row;
      }),
    );

    setDrafts((previous) => {
      const next = { ...previous };
      savedRows.forEach((saved) => {
        next[saved.id] = {
          ...(next[saved.id] || {}),
          unitPrice: saved.unit_price ?? '',
          quantity: saved.price_quantity ?? '',
        };
      });
      return next;
    });
  };

  const handleSaveProductRow = async (row) => {
    setLoading(true);
    clearMessages();

    try {
      const saved = await saveProductRow(row);
      applySavedProducts([saved]);
      setSuccess(`${row.product_code} の単価・数量を保存しました`);
    } catch (saveError) {
      // eslint-disable-next-line no-console
      console.error(saveError);
      setError(saveError?.message || '単価・数量の保存に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  const saveAllProducts = async () => {
    setLoading(true);
    clearMessages();

    try {
      const savedRows = [];
      for (const row of filteredRows) {
        savedRows.push(await saveProductRow(row));
      }
      applySavedProducts(savedRows);
      setSuccess('絞り込み対象の商品を一括保存しました');
    } catch (saveError) {
      // eslint-disable-next-line no-console
      console.error(saveError);
      setError(saveError?.message || '一括保存に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  const nextSortOrder = useMemo(
    () =>
      changeEntries.reduce(
        (maximum, entry) => Math.max(maximum, Number(entry.sortOrder || 0)),
        0,
      ) + 10,
    [changeEntries],
  );

  const addChangeEntryForProduct = (row) => {
    const draft = drafts[row.id] || {};
    const entry = {
      clientKey: createClientKey('price-change'),
      id: null,
      productId: row.id,
      pdfSelected: true,
      orderNo: row.automaticOrderNo || '',
      deliveryDate: row.automaticDeliveryDate || '',
      quantity: draft.quantity ?? row.price_quantity ?? '',
      unitPrice: draft.unitPrice ?? row.unit_price ?? '',
      note: '',
      sortOrder: nextSortOrder,
      isNew: true,
      dirty: true,
    };

    setChangeEntries((previous) => [entry, ...previous]);
    setChangeQuery(row.product_code);
    setChangePage(1);
    setSuccess(`${row.product_code} の価格変更行を追加しました。注文番号・納品日等を修正して保存してください。`);
  };

  const duplicateChangeEntry = (entry) => {
    const duplicate = {
      ...entry,
      clientKey: createClientKey('price-change-copy'),
      id: null,
      pdfSelected: true,
      sortOrder: nextSortOrder,
      isNew: true,
      dirty: true,
    };

    setChangeEntries((previous) => {
      const index = previous.findIndex((item) => item.clientKey === entry.clientKey);
      if (index < 0) return [duplicate, ...previous];
      const next = [...previous];
      next.splice(index + 1, 0, duplicate);
      return next;
    });

    setChangeQuery(entry.product?.product_code || '');
    setChangePage(1);
    setSuccess('行を複製しました。注文番号・納品日・数量等を修正して保存してください。');
  };

  const copyEstimateValuesToEntry = (entry) => {
    const product = productMap.get(entry.productId);
    if (!product) return;
    const draft = drafts[product.id] || {};

    updateChangeEntry(entry.clientKey, {
      orderNo: entry.orderNo || product.automaticOrderNo || '',
      deliveryDate: entry.deliveryDate || product.automaticDeliveryDate || '',
      quantity: draft.quantity ?? product.price_quantity ?? '',
      unitPrice: draft.unitPrice ?? product.unit_price ?? '',
      pdfSelected: true,
    });
  };

  const changeEntryPayload = (entry) => ({
    product_id: entry.productId,
    pdf_selected: Boolean(entry.pdfSelected),
    order_no: String(entry.orderNo || '').trim() || null,
    delivery_date: String(entry.deliveryDate || '').trim() || null,
    quantity: nonNegativeInteger(entry.quantity),
    unit_price: Math.max(0, safeNumber(entry.unitPrice)),
    note: String(entry.note || '').trim() || null,
    sort_order: Number(entry.sortOrder || 0),
  });

  const persistChangeEntry = async (entry) => {
    if (entry.id) {
      const { data, error: updateError } = await supabase
        .from('product_price_change_entries')
        .update(changeEntryPayload(entry))
        .eq('id', entry.id)
        .select(
          'id, product_id, pdf_selected, order_no, delivery_date, quantity, unit_price, note, sort_order, created_at, updated_at',
        )
        .single();

      if (updateError) throw updateError;
      return data;
    }

    const { data, error: insertError } = await supabase
      .from('product_price_change_entries')
      .insert(changeEntryPayload(entry))
      .select(
        'id, product_id, pdf_selected, order_no, delivery_date, quantity, unit_price, note, sort_order, created_at, updated_at',
      )
      .single();

    if (insertError) throw insertError;
    return data;
  };

  const applyPersistedEntry = (clientKey, saved) => {
    setChangeEntries((previous) =>
      previous.map((entry) =>
        entry.clientKey === clientKey
          ? {
              clientKey: saved.id,
              id: saved.id,
              productId: saved.product_id,
              pdfSelected: Boolean(saved.pdf_selected),
              orderNo: saved.order_no ?? '',
              deliveryDate: saved.delivery_date ?? '',
              quantity: saved.quantity ?? '',
              unitPrice: saved.unit_price ?? '',
              note: saved.note ?? '',
              sortOrder: Number(saved.sort_order || 0),
              isNew: false,
              dirty: false,
            }
          : entry,
      ),
    );
  };

  const handleSaveChangeEntry = async (entry) => {
    setLoading(true);
    clearMessages();

    try {
      const saved = await persistChangeEntry(entry);
      applyPersistedEntry(entry.clientKey, saved);
      const product = productMap.get(entry.productId);
      setSuccess(`${product?.product_code || '価格変更行'} を保存しました`);
    } catch (saveError) {
      // eslint-disable-next-line no-console
      console.error(saveError);
      setError(saveError?.message || '価格変更行の保存に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  const saveFilteredChangeEntries = async () => {
    const targets = filteredChangeEntries.filter((entry) => entry.dirty || entry.isNew);
    if (targets.length === 0) {
      setSuccess('保存が必要な価格変更行はありません');
      return;
    }

    setLoading(true);
    clearMessages();

    try {
      const savedByClientKey = new Map();
      for (const entry of targets) {
        const saved = await persistChangeEntry(entry);
        savedByClientKey.set(entry.clientKey, saved);
      }

      setChangeEntries((previous) =>
        previous.map((entry) => {
          const saved = savedByClientKey.get(entry.clientKey);
          if (!saved) return entry;
          return {
            clientKey: saved.id,
            id: saved.id,
            productId: saved.product_id,
            pdfSelected: Boolean(saved.pdf_selected),
            orderNo: saved.order_no ?? '',
            deliveryDate: saved.delivery_date ?? '',
            quantity: saved.quantity ?? '',
            unitPrice: saved.unit_price ?? '',
            note: saved.note ?? '',
            sortOrder: Number(saved.sort_order || 0),
            isNew: false,
            dirty: false,
          };
        }),
      );

      setSuccess(`${targets.length}件の価格変更行を保存しました`);
    } catch (saveError) {
      // eslint-disable-next-line no-console
      console.error(saveError);
      setError(saveError?.message || '価格変更行の一括保存に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  const removeChangeEntry = async (entry) => {
    const product = productMap.get(entry.productId);
    const label = `${product?.product_code || ''} ${entry.orderNo || ''}`.trim();

    if (!window.confirm(`${label || 'この価格変更行'}を削除します。よろしいですか？`)) {
      return;
    }

    if (!entry.id) {
      setChangeEntries((previous) =>
        previous.filter((item) => item.clientKey !== entry.clientKey),
      );
      setSuccess('未保存の複製行を削除しました');
      return;
    }

    setLoading(true);
    clearMessages();

    try {
      const { error: deleteError } = await supabase
        .from('product_price_change_entries')
        .delete()
        .eq('id', entry.id);

      if (deleteError) throw deleteError;

      setChangeEntries((previous) =>
        previous.filter((item) => item.clientKey !== entry.clientKey),
      );
      setSuccess('価格変更行を削除しました');
    } catch (deleteError) {
      // eslint-disable-next-line no-console
      console.error(deleteError);
      setError(deleteError?.message || '価格変更行の削除に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  const selectedChangeRows = useMemo(() => {
    return enrichedChangeEntries
      .filter((entry) => entry.pdfSelected)
      .map((entry) => {
        const quantity = nonNegativeInteger(entry.quantity);
        const unitPrice = Math.max(0, safeNumber(entry.unitPrice));

        return {
          id: entry.id || entry.clientKey,
          orderNo: String(entry.orderNo || '').trim(),
          deliveryDate: String(entry.deliveryDate || '').trim(),
          productCode: entry.product.product_code,
          productName: entry.product.name || '',
          productTypeLabel: productTypeLabel(entry.product.product_type),
          specification: entry.product.specification || '-',
          quantity,
          unitPrice,
          amount: quantity * unitPrice,
          note: String(entry.note || '').trim(),
        };
      })
      .sort((left, right) => {
        if (!left.orderNo && right.orderNo) return 1;
        if (left.orderNo && !right.orderNo) return -1;

        const orderComparison = naturalCompare(left.orderNo, right.orderNo);
        if (orderComparison !== 0) return orderComparison;

        if (!left.deliveryDate && right.deliveryDate) return 1;
        if (left.deliveryDate && !right.deliveryDate) return -1;
        const dateComparison = String(left.deliveryDate).localeCompare(String(right.deliveryDate));
        if (dateComparison !== 0) return dateComparison;

        return naturalCompare(left.productCode, right.productCode);
      });
  }, [enrichedChangeEntries]);

  const priceChangePages = useMemo(
    () => chunkRows(selectedChangeRows, PRICE_CHANGE_ROWS_PER_PAGE),
    [selectedChangeRows],
  );

  const downloadPriceListPdf = async () => {
    if (!priceListPdfRef.current) return;

    setLoading(true);
    clearMessages();

    try {
      const canvas = await html2canvas(priceListPdfRef.current, {
        scale: 2,
        backgroundColor: '#ffffff',
        useCORS: true,
        scrollY: 0,
        windowWidth: priceListPdfRef.current.scrollWidth,
        windowHeight: priceListPdfRef.current.scrollHeight,
      });

      const imageData = canvas.toDataURL('image/png');
      const pdf = new jsPDF('p', 'mm', 'a4');
      const pdfWidth = pdf.internal.pageSize.getWidth();
      const pdfHeight = pdf.internal.pageSize.getHeight();
      const margin = 8;
      const imageWidth = pdfWidth - margin * 2;
      const imageHeight = (canvas.height * imageWidth) / canvas.width;

      let y = margin;
      pdf.addImage(imageData, 'PNG', margin, y, imageWidth, imageHeight);

      let heightLeft = imageHeight - (pdfHeight - margin * 2);
      while (heightLeft > 0) {
        pdf.addPage();
        y = margin - (imageHeight - heightLeft);
        pdf.addImage(imageData, 'PNG', margin, y, imageWidth, imageHeight);
        heightLeft -= pdfHeight - margin * 2;
      }

      downloadBlob(pdf.output('blob'), 'product_unit_prices_and_quantities.pdf');
    } catch (pdfError) {
      // eslint-disable-next-line no-console
      console.error(pdfError);
      setError(pdfError?.message || '単価一覧PDFの作成に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  const downloadPriceChangePdf = async () => {
    if (selectedChangeRows.length === 0) {
      setError('価格変更一覧PDFへ載せる行を1件以上選択してください');
      return;
    }

    setLoading(true);
    clearMessages();

    try {
      await new Promise((resolve) => requestAnimationFrame(() => resolve()));
      const pageNodes = Array.from(
        priceChangePdfRef.current?.querySelectorAll('[data-price-change-pdf-page="true"]') || [],
      );

      if (pageNodes.length === 0) {
        throw new Error('価格変更一覧PDFの印刷対象がありません');
      }

      const pdf = new jsPDF('p', 'mm', 'a4');
      const pdfWidth = pdf.internal.pageSize.getWidth();
      const pdfHeight = pdf.internal.pageSize.getHeight();

      for (let index = 0; index < pageNodes.length; index += 1) {
        const canvas = await html2canvas(pageNodes[index], {
          scale: 2,
          backgroundColor: '#ffffff',
          useCORS: true,
          scrollY: 0,
          windowWidth: pageNodes[index].scrollWidth,
          windowHeight: pageNodes[index].scrollHeight,
        });

        if (index > 0) pdf.addPage();
        const imageData = canvas.toDataURL('image/png');
        const ratio = Math.min(pdfWidth / canvas.width, pdfHeight / canvas.height);
        const imageWidth = canvas.width * ratio;
        const imageHeight = canvas.height * ratio;
        const x = (pdfWidth - imageWidth) / 2;
        const y = (pdfHeight - imageHeight) / 2;
        pdf.addImage(imageData, 'PNG', x, y, imageWidth, imageHeight);
      }

      const date = new Date();
      const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(
        date.getDate(),
      ).padStart(2, '0')}`;
      downloadBlob(pdf.output('blob'), `price_change_estimate_${stamp}.pdf`);
    } catch (pdfError) {
      // eslint-disable-next-line no-console
      console.error(pdfError);
      setError(pdfError?.message || '価格変更一覧PDFの作成に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Box sx={{ p: 2 }}>
      <Stack spacing={2}>
        <Box>
          <Typography variant="h4" fontWeight={900}>
            単価登録【数量・商品別単価】
          </Typography>
          <Typography variant="body2" sx={{ mt: 0.5, color: 'text.secondary' }}>
            見積作成で保存した「見積り用の数量」と、見積合計を数量で割った単価を自動反映します。価格変更行は同一品番を複数作成でき、注文番号・納品日・数量ごとに管理できます。
          </Typography>
        </Box>

        {error && <Alert severity="error">{error}</Alert>}
        {success && <Alert severity="success">{success}</Alert>}

        {loading && (
          <Stack direction="row" spacing={1} alignItems="center">
            <CircularProgress size={18} />
            <Typography variant="body2">処理中…</Typography>
          </Stack>
        )}

        <Paper sx={{ p: 2 }}>
          <Stack spacing={1.5}>
            <Stack direction={{ xs: 'column', xl: 'row' }} spacing={1.5}>
              <TextField
                fullWidth
                label="現在単価：品番・商品名・注文番号・納品日・仕様で絞り込み"
                value={masterQuery}
                onChange={(event) => setMasterQuery(event.target.value)}
              />

              {isStaff && (
                <Button variant="contained" onClick={saveAllProducts} disabled={loading}>
                  絞り込み対象を一括保存
                </Button>
              )}

              <Button variant="outlined" onClick={downloadPriceListPdf} disabled={loading}>
                単価一覧PDF
              </Button>

              <Button variant="outlined" onClick={load} disabled={loading}>
                再読み込み
              </Button>
            </Stack>

            <Divider />

            <Box>
              <Typography variant="h6" fontWeight={900}>
                現在の単価・数量
              </Typography>
              <Typography variant="body2" color="text.secondary">
                100品番を超えても検索・ページ切替で管理できます。「価格変更行を追加」で、その品番の提出行を作成します。
              </Typography>
            </Box>

            <Box sx={{ overflow: 'auto', maxHeight: 660, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
              <Table stickyHeader size="small" sx={{ minWidth: 1250 }}>
                <TableHead>
                  <TableRow>
                    <TableCell>品番</TableCell>
                    <TableCell>商品種類</TableCell>
                    <TableCell>商品名</TableCell>
                    <TableCell>初回単価</TableCell>
                    <TableCell>商品別単価</TableCell>
                    <TableCell>数量</TableCell>
                    <TableCell>見積仕様</TableCell>
                    <TableCell align="right">操作</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {pagedRows.map((row) => {
                    const draft = drafts[row.id] || {};
                    return (
                      <TableRow key={row.id} hover>
                        <TableCell sx={{ fontWeight: 900 }}>{row.product_code}</TableCell>
                        <TableCell>{productTypeLabel(row.product_type)}</TableCell>
                        <TableCell>{row.name || '-'}</TableCell>
                        <TableCell>
                          {row.initial_unit_price == null
                            ? '-'
                            : `@${formatUnitPrice(row.initial_unit_price)}円`}
                        </TableCell>
                        <TableCell sx={{ minWidth: 180 }}>
                          <TextField
                            size="small"
                            value={draft.unitPrice ?? ''}
                            onChange={(event) =>
                              updateDraft(row.id, { unitPrice: event.target.value })
                            }
                            placeholder="例：482.00"
                            fullWidth
                            InputProps={{ readOnly: !isStaff }}
                          />
                        </TableCell>
                        <TableCell sx={{ minWidth: 150 }}>
                          <TextField
                            size="small"
                            value={draft.quantity ?? ''}
                            onChange={(event) =>
                              updateDraft(row.id, { quantity: event.target.value })
                            }
                            placeholder="例：500"
                            fullWidth
                            InputProps={{ readOnly: !isStaff }}
                          />
                        </TableCell>
                        <TableCell sx={{ minWidth: 300 }}>
                          <Typography variant="body2">{row.specification || '-'}</Typography>
                        </TableCell>
                        <TableCell align="right" sx={{ minWidth: 250 }}>
                          {isStaff ? (
                            <Stack direction="row" spacing={0.8} justifyContent="flex-end">
                              <Button
                                size="small"
                                variant="outlined"
                                onClick={() => addChangeEntryForProduct(row)}
                              >
                                価格変更行を追加
                              </Button>
                              <Button
                                size="small"
                                variant="outlined"
                                onClick={() => handleSaveProductRow(row)}
                                disabled={loading}
                              >
                                保存
                              </Button>
                            </Stack>
                          ) : (
                            <Typography variant="caption" color="text.secondary">
                              閲覧のみ
                            </Typography>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}

                  {pagedRows.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={8} sx={{ textAlign: 'center', color: 'text.secondary' }}>
                        計画書登録済みの商品がありません。
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </Box>

            <PageControls
              count={filteredRows.length}
              page={masterPage}
              pageSize={masterPageSize}
              onPageChange={setMasterPage}
              onPageSizeChange={setMasterPageSize}
              label="現在単価一覧"
            />
          </Stack>
        </Paper>

        <Paper sx={{ p: 2 }}>
          <Stack spacing={1.5}>
            <Stack
              direction={{ xs: 'column', lg: 'row' }}
              spacing={1.2}
              alignItems={{ lg: 'center' }}
            >
              <Box sx={{ flex: 1 }}>
                <Typography variant="h6" fontWeight={900}>
                  価格変更一覧PDFの対象行
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  注文番号と品番の間に「納品日」を保存・表示します。同じ品番を複製し、注文番号・納品日・数量を変えて複数行でPDFへ出力できます。
                </Typography>
              </Box>

              <Chip
                color={selectedChangeRows.length > 0 ? 'primary' : 'default'}
                label={`PDF対象 ${selectedChangeRows.length}件`}
              />

              {isStaff && (
                <Button variant="contained" onClick={saveFilteredChangeEntries} disabled={loading}>
                  絞り込み対象の未保存行を一括保存
                </Button>
              )}

              <Button
                variant="outlined"
                onClick={downloadPriceChangePdf}
                disabled={loading || selectedChangeRows.length === 0}
              >
                価格変更一覧PDF（{selectedChangeRows.length}件）
              </Button>
            </Stack>

            <TextField
              fullWidth
              label="価格変更行：注文番号・納品日・品番・商品名・仕様・備考で絞り込み"
              value={changeQuery}
              onChange={(event) => setChangeQuery(event.target.value)}
            />

            <Box sx={{ overflow: 'auto', maxHeight: 760, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
              <Table stickyHeader size="small" sx={{ minWidth: 1900 }}>
                <TableHead>
                  <TableRow>
                    <TableCell>対象</TableCell>
                    <TableCell>注文番号</TableCell>
                    <TableCell>納品日</TableCell>
                    <TableCell>品番・商品名</TableCell>
                    <TableCell>仕様</TableCell>
                    <TableCell>初回単価</TableCell>
                    <TableCell>変更数量</TableCell>
                    <TableCell>変更単価</TableCell>
                    <TableCell>変更後金額</TableCell>
                    <TableCell>備考</TableCell>
                    <TableCell align="right">操作</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {pagedChangeEntries.map((entry) => {
                    const product = entry.product;
                    const quantity = nonNegativeInteger(entry.quantity);
                    const unitPrice = Math.max(0, safeNumber(entry.unitPrice));
                    const amount = quantity * unitPrice;

                    return (
                      <TableRow
                        key={entry.clientKey}
                        hover
                        selected={Boolean(entry.pdfSelected)}
                        sx={entry.isNew ? { '& td': { bgcolor: 'rgba(77, 208, 225, 0.07)' } } : undefined}
                      >
                        <TableCell sx={{ minWidth: 125 }}>
                          <Stack spacing={0.4}>
                            <FormControlLabel
                              control={
                                <Checkbox
                                  checked={Boolean(entry.pdfSelected)}
                                  onChange={(event) =>
                                    updateChangeEntry(entry.clientKey, {
                                      pdfSelected: event.target.checked,
                                    })
                                  }
                                  disabled={!isStaff}
                                />
                              }
                              label={entry.pdfSelected ? 'PDF対象' : '対象外'}
                            />
                            {(entry.isNew || entry.dirty) && (
                              <Chip
                                size="small"
                                color="warning"
                                variant="outlined"
                                label={entry.isNew ? '新規・未保存' : '変更あり'}
                              />
                            )}
                          </Stack>
                        </TableCell>

                        <TableCell sx={{ minWidth: 190 }}>
                          <TextField
                            size="small"
                            value={entry.orderNo}
                            onChange={(event) =>
                              updateChangeEntry(entry.clientKey, { orderNo: event.target.value })
                            }
                            placeholder={product.automaticOrderNo || '例：WA001'}
                            fullWidth
                            InputProps={{ readOnly: !isStaff }}
                          />
                        </TableCell>

                        <TableCell sx={{ minWidth: 175 }}>
                          <TextField
                            type="date"
                            size="small"
                            value={entry.deliveryDate}
                            onChange={(event) =>
                              updateChangeEntry(entry.clientKey, {
                                deliveryDate: event.target.value,
                              })
                            }
                            fullWidth
                            InputLabelProps={{ shrink: true }}
                            InputProps={{ readOnly: !isStaff }}
                          />
                        </TableCell>

                        <TableCell sx={{ minWidth: 220 }}>
                          <Typography fontWeight={900}>{product.product_code}</Typography>
                          <Typography variant="caption" color="text.secondary">
                            {product.name || '-'} / {productTypeLabel(product.product_type)}
                          </Typography>
                        </TableCell>

                        <TableCell sx={{ minWidth: 310 }}>
                          <Typography variant="body2">{product.specification || '-'}</Typography>
                        </TableCell>

                        <TableCell sx={{ minWidth: 120 }}>
                          {product.initial_unit_price == null
                            ? '-'
                            : `@${formatUnitPrice(product.initial_unit_price)}円`}
                        </TableCell>

                        <TableCell sx={{ minWidth: 145 }}>
                          <TextField
                            size="small"
                            value={entry.quantity}
                            onChange={(event) =>
                              updateChangeEntry(entry.clientKey, { quantity: event.target.value })
                            }
                            fullWidth
                            InputProps={{ readOnly: !isStaff }}
                          />
                        </TableCell>

                        <TableCell sx={{ minWidth: 145 }}>
                          <TextField
                            size="small"
                            value={entry.unitPrice}
                            onChange={(event) =>
                              updateChangeEntry(entry.clientKey, { unitPrice: event.target.value })
                            }
                            fullWidth
                            InputProps={{ readOnly: !isStaff }}
                          />
                        </TableCell>

                        <TableCell sx={{ minWidth: 130, fontWeight: 900 }}>
                          {yen(amount)}
                        </TableCell>

                        <TableCell sx={{ minWidth: 230 }}>
                          <TextField
                            size="small"
                            value={entry.note}
                            onChange={(event) =>
                              updateChangeEntry(entry.clientKey, { note: event.target.value })
                            }
                            placeholder="変更理由など（任意）"
                            fullWidth
                            InputProps={{ readOnly: !isStaff }}
                          />
                        </TableCell>

                        <TableCell align="right" sx={{ minWidth: 360 }}>
                          {isStaff ? (
                            <Stack direction="row" spacing={0.7} justifyContent="flex-end">
                              <Tooltip title="現在の見積単価・数量・最新注文番号・最初の納品日を反映します">
                                <Button
                                  size="small"
                                  variant="outlined"
                                  onClick={() => copyEstimateValuesToEntry(entry)}
                                >
                                  見積値を反映
                                </Button>
                              </Tooltip>
                              <Button
                                size="small"
                                variant="outlined"
                                onClick={() => handleSaveChangeEntry(entry)}
                                disabled={loading}
                              >
                                保存
                              </Button>
                              <Button
                                size="small"
                                variant="outlined"
                                onClick={() => duplicateChangeEntry(entry)}
                              >
                                複製
                              </Button>
                              <Button
                                size="small"
                                variant="outlined"
                                color="error"
                                onClick={() => removeChangeEntry(entry)}
                                disabled={loading}
                              >
                                削除
                              </Button>
                            </Stack>
                          ) : (
                            <Typography variant="caption" color="text.secondary">
                              閲覧のみ
                            </Typography>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}

                  {pagedChangeEntries.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={11} sx={{ textAlign: 'center', color: 'text.secondary' }}>
                        価格変更行がありません。上の「現在の単価・数量」から対象品番の「価格変更行を追加」を押してください。
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </Box>

            <PageControls
              count={filteredChangeEntries.length}
              page={changePage}
              pageSize={changePageSize}
              onPageChange={setChangePage}
              onPageSizeChange={setChangePageSize}
              label="価格変更行一覧"
            />
          </Stack>
        </Paper>

        {/* 単価一覧PDF用 */}
        <Box sx={{ position: 'absolute', top: -99999, left: -99999 }}>
          <Box
            ref={priceListPdfRef}
            sx={{
              width: 800,
              p: 3,
              bgcolor: '#fff',
              color: '#111',
              fontFamily:
                '"Yu Gothic", "YuGothic", "Hiragino Kaku Gothic ProN", Meiryo, sans-serif',
            }}
          >
            <Typography variant="h5" fontWeight={900}>
              計画書登録済み商品　単価・数量一覧
            </Typography>
            <Typography variant="body2" sx={{ mt: 0.5 }}>
              出力日時：{new Date().toLocaleString('ja-JP')}
            </Typography>
            <Divider sx={{ my: 2, borderColor: '#999' }} />

            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr>
                  {['品番', '商品種類', '商品名', '商品別単価', '数量'].map((label) => (
                    <th
                      key={label}
                      style={{ border: '1px solid #333', padding: 7, background: '#eee' }}
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => {
                  const draft = drafts[row.id] || {};
                  return (
                    <tr key={`pdf-${row.id}`}>
                      <td style={{ border: '1px solid #333', padding: 7 }}>{row.product_code}</td>
                      <td style={{ border: '1px solid #333', padding: 7 }}>
                        {productTypeLabel(row.product_type)}
                      </td>
                      <td style={{ border: '1px solid #333', padding: 7 }}>{row.name || ''}</td>
                      <td style={{ border: '1px solid #333', padding: 7, textAlign: 'right' }}>
                        {formatUnitPrice(draft.unitPrice)}円
                      </td>
                      <td style={{ border: '1px solid #333', padding: 7, textAlign: 'right' }}>
                        {nonNegativeInteger(draft.quantity).toLocaleString('ja-JP')}冊
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Box>
        </Box>

        {/* 価格変更一覧PDF用 */}
        <Box sx={{ position: 'absolute', top: -99999, left: -99999 }}>
          <div ref={priceChangePdfRef}>
            {priceChangePages.map((pageRows, index) => (
              <PriceChangePdfPage
                key={`price-change-page-${index}`}
                rows={pageRows}
                pageNumber={index + 1}
                pageCount={priceChangePages.length}
              />
            ))}
          </div>
        </Box>
      </Stack>
    </Box>
  );
}
