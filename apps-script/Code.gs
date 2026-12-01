const SHEET_ID = "175ba3frE1EriUa3HR_TtezaOLjg4IM0Ssbr4Q7In9OU";

// ── CONFIGURAÇÃO ─────────────────────────────────────────────────────────────
const IP_HANDLE   = "yalleybr";                                   // InfiniteTag sem o $
const SITE_URL    = "https://glamour-shoes.vercel.app";
const SCRIPT_URL  = "https://script.google.com/macros/s/AKfycbw1Pdwu6HC8RzYZplOuhZtYw4kbVcLJPWG35DMElEKiLg4ckebqvRcUHfZMUh_zZu3k/exec";
// A senha do Admin fica em Configurações do projeto > Propriedades do script (ADMIN_PASS), nunca no código.
const TOKEN_DIAS  = 30;
const TZ          = "America/Belem";

const H_PROD = ["id","code","gender","name","desc","price","cost","image","featured","stock","varejo"];
const H_ORD  = ["id","date","dateStr","client","phone","items","total","status","origin","ref","comissao","comissaoPaga","pago","pagamento","endereco"];
const H_CRM  = ["id","name","phone","orders","pending","lastOrder","since"];
const H_AFI  = ["codigo","nome","whatsapp","pix","comissao","ativo","criado","chave","status","instagram","cidade","aceite"];
const H_CLQ  = ["codigo","data","cliques"];
const H_SAQ  = ["id","codigo","nome","valor","pix","status","solicitadoEm","atualizadoEm","pedidos","obs"];
// Crediário (vendas a prazo): uma linha por venda; parcelas e contatos de cobrança em JSON
const H_CRED = ["id","nome","phone","descricao","pedido","total","entrada","entradaForma","criado","multa","juros","periodicidade","status","cancelado","canceladoEm","obs","parcelas","contatos","cliente","avalista","promissorias"];
// Compras das fábricas (reposição de estoque): uma linha por pedido feito à fábrica, com o frete
const H_COMP = ["id","data","fabrica","numero","pares","valor","frete","total","forma","status","chegada","obs"];
// Vídeos guardados em nuvem (Google Drive ou outro link), usados nas divulgações e campanhas
const H_VID  = ["id","titulo","link","legenda","produto","usos","criado"];
const DIAS_LIBERACAO = 1;   // comissão fica disponível para saque 1 dia depois da venda
const SAQUE_MINIMO   = 10;  // R$
const COMISSAO_PADRAO = 20; // % de quem se cadastra pelo link público (o Admin pode mudar em Afiliados)
const RESERVA_HORAS  = 48;  // o pedido segura o estoque por este tempo; sem pagamento/confirmação, volta para o estoque

function doGet(e)  { return handleRequest(e); }
function doPost(e) { return handleRequest(e); }

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function handleRequest(e) {
  try {
    let p = {};
    if (e && e.postData && e.postData.contents) { try { p = JSON.parse(e.postData.contents); } catch (x) { p = {}; } }
    if (e && e.parameter) Object.keys(e.parameter).forEach(k => { if (p[k] === undefined) p[k] = e.parameter[k]; });

    // Aviso automático da InfinitePay: chega sem "action"
    let action = p.action;
    if (!action && p.order_nsu && (p.invoice_slug || p.transaction_nsu)) action = "webhook";
    action = action || "load";

    const ss = SpreadsheetApp.openById(SHEET_ID);
    const admin = isAdmin_(p.token);

    switch (action) {
      case "load": {
        expiraReservasCache_(ss);
        // Visitante não vê preço de custo, pedidos, clientes nem afiliados
        const prods = loadProducts(ss);
        const out = { ok: true, admin: admin, products: admin ? prods : prods.map(x => { const c = Object.assign({}, x); delete c.cost; return c; }) };
        if (admin) { out.orders = loadOrders(ss); out.crm = loadCRM(ss); out.afiliados = withLock_(() => ensureChaves_(ss)); out.saques = loadSaques(ss); out.comissaoPadrao = comissaoPadrao_(); out.cliques = resumoCliques_(ss); out.crediario = loadCrediario_(ss); out.compras = loadCompras_(ss); out.videos = loadVideos_(ss); }
        return json_(out);
      }
      case "login":      return json_(login_(p.pass));
      case "logout":     revokeToken_(p.token); return json_({ ok: true });
      case "changePass": {
        if (!admin) return json_({ ok: false, auth: false, error: "Faça login novamente." });
        if (!p.newPass || String(p.newPass).length < 6) return json_({ ok: false, error: "A senha precisa ter pelo menos 6 caracteres." });
        PropertiesService.getScriptProperties().setProperty("ADMIN_PASS", String(p.newPass));
        return json_({ ok: true });
      }
      case "createOrder": return json_(withLock_(() => { expiraReservas_(ss); return createOrder_(ss, p, false); }));
      case "checkout":    return json_(withLock_(() => { expiraReservas_(ss); return createOrder_(ss, p, true); }));
      case "pedidoEstoque": {
        if (!admin) return json_({ ok: false, auth: false, error: "Faça login novamente." });
        return json_(withLock_(() => pedidoEstoque_(ss, p.id, p.acao)));
      }
      case "confirm":
      case "webhook":     return json_(withLock_(() => confirmPayment_(ss, p)));
      case "lookupClient": return json_(lookupClient_(ss, p.phone));
      case "afiliadoPainel": return json_(afiliadoPainel_(ss, p.chave));
      case "clique":         return json_(registraClique_(ss, p.ref));
      case "infoCadastro":   return json_({ ok: true, comissao: comissaoPadrao_(), saqueMinimo: SAQUE_MINIMO, diasLiberacao: DIAS_LIBERACAO });
      case "cadastroAfiliado": return json_(withLock_(() => cadastroAfiliado_(ss, p)));
      case "setComissaoPadrao": {
        if (!admin) return json_({ ok: false, auth: false, error: "Faça login novamente." });
        const n = Number(String(p.comissao).replace(",", "."));
        if (!(n > 0 && n <= 50)) return json_({ ok: false, error: "Comissão entre 1% e 50%." });
        PropertiesService.getScriptProperties().setProperty("COMISSAO_PADRAO", String(n));
        return json_({ ok: true, comissao: n });
      }
      case "solicitarSaque": return json_(withLock_(() => solicitarSaque_(ss, p.chave)));
      case "saqueStatus": {
        if (!admin) return json_({ ok: false, auth: false, error: "Faça login novamente." });
        return json_(withLock_(() => saqueStatus_(ss, p.id, p.status, p.obs)));
      }
      case "novaChave": {
        if (!admin) return json_({ ok: false, auth: false, error: "Faça login novamente." });
        return json_(withLock_(() => novaChave_(ss, p.codigo)));
      }
      case "saveCrediario": {
        if (!admin) return json_({ ok: false, auth: false, error: "Faça login novamente." });
        const lista = typeof p.crediario === "string" ? JSON.parse(p.crediario) : p.crediario;
        if (!Array.isArray(lista)) return json_({ ok: false, error: "Lista do crediário inválida." });
        withLock_(() => saveCrediario_(ss, lista));
        return json_({ ok: true });
      }
      case "saveCompras": {
        if (!admin) return json_({ ok: false, auth: false, error: "Faça login novamente." });
        const lista = typeof p.compras === "string" ? JSON.parse(p.compras) : p.compras;
        if (!Array.isArray(lista)) return json_({ ok: false, error: "Lista de compras inválida." });
        withLock_(() => saveCompras_(ss, lista));
        return json_({ ok: true });
      }
      case "saveVideos": {
        if (!admin) return json_({ ok: false, auth: false, error: "Faça login novamente." });
        const lista = typeof p.videos === "string" ? JSON.parse(p.videos) : p.videos;
        if (!Array.isArray(lista)) return json_({ ok: false, error: "Lista de vídeos inválida." });
        withLock_(() => saveVideos_(ss, lista));
        return json_({ ok: true });
      }
      case "saveProducts": case "saveOrders": case "saveCRM": case "saveAll": case "saveAfiliados": {
        if (!admin) return json_({ ok: false, auth: false, error: "Faça login novamente." });
        withLock_(() => {
          const arr = v => typeof v === "string" ? JSON.parse(v) : v;
          if ((action === "saveProducts" || action === "saveAll") && p.products) saveProducts(ss, arr(p.products), p.base ? arr(p.base) : null);
          // painel antigo manda produtos sem "base" e já mexeu no estoque sozinho: aí os pedidos não mexem de novo
          if ((action === "saveOrders"   || action === "saveAll") && p.orders)   saveOrders(ss, arr(p.orders), !(p.products && !p.base));
          if ((action === "saveCRM"      || action === "saveAll") && p.crm)      saveCRM(ss, arr(p.crm));
          if ((action === "saveAfiliados"|| action === "saveAll") && p.afiliados) saveAfiliados(ss, arr(p.afiliados));
        });
        return json_({ ok: true });
      }
      default: return json_({ ok: false, error: "Ação desconhecida" });
    }
  } catch (err) {
    return json_({ ok: false, error: err.message });
  }
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// ── ACESSO DO ADMIN ──────────────────────────────────────────────────────────
function login_(pass) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get("login_fails") || 0);
  if (fails >= 5) return { ok: false, error: "Muitas tentativas. Aguarde 15 minutos." };
  const props = PropertiesService.getScriptProperties();
  const real = props.getProperty("ADMIN_PASS");
  if (!real) return { ok: false, error: "Senha do Admin não configurada no Apps Script." };
  if (String(pass || "") !== real) {
    cache.put("login_fails", String(fails + 1), 900);
    return { ok: false, error: "Senha incorreta!" };
  }
  cache.remove("login_fails");
  const now = Date.now();
  const all = props.getProperties();
  Object.keys(all).forEach(k => { if (k.indexOf("tok_") === 0 && Number(all[k]) < now) props.deleteProperty(k); });
  const token = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
  props.setProperty("tok_" + token, String(now + TOKEN_DIAS * 864e5));
  return { ok: true, token: token };
}
function isAdmin_(token) {
  if (!token || !/^[a-f0-9]{64}$/.test(String(token))) return false;
  const exp = PropertiesService.getScriptProperties().getProperty("tok_" + token);
  return !!exp && Number(exp) > Date.now();
}
function revokeToken_(token) {
  if (token && /^[a-f0-9]{64}$/.test(String(token))) PropertiesService.getScriptProperties().deleteProperty("tok_" + token);
}

// ── PEDIDO DO CATÁLOGO (preços e estoque conferidos aqui, nunca no site) ─────
// Telefone canônico: DDD + número, só dígitos (sem 55 e sem 0 na frente)
function phoneKey_(v) {
  let d = String(v || "").replace(/\D/g, "").replace(/^0+/, "");
  if ((d.length === 12 || d.length === 13) && d.indexOf("55") === 0) d = d.slice(2);
  if (d.length === 10 && /[6-9]/.test(d.charAt(2))) d = d.slice(0, 2) + "9" + d.slice(2);
  return d;
}
function samePhone_(a, b) { const x = phoneKey_(a); return !!x && x === phoneKey_(b); }

// Catálogo público: devolve só o PRIMEIRO nome do cadastro daquele celular (LGPD).
function lookupClient_(ss, phone) {
  const k = phoneKey_(phone);
  if (!(k.length === 11 || k.length === 10)) return { ok: true };
  const sh = ss.getSheetByName("CRM");
  if (!sh) return { ok: true };
  const rows = sh.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (!samePhone_(rows[i][2], k)) continue;
    const full = String(rows[i][1] || "").trim();
    if (!full || /\d/.test(full) || /^contatos?\b/i.test(full)) continue; // nome provisório: tenta outro cadastro do mesmo número
    const first = full.split(/\s+/)[0];
    return { ok: true, nome: first.charAt(0).toUpperCase() + first.slice(1).toLowerCase() };
  }
  return { ok: true };
}

function createOrder_(ss, p, pay) {
  const mode   = p.mode === "varejo" ? "varejo" : "atacado";
  const client = String(p.client || "").trim().slice(0, 80);
  const phone  = phoneKey_(p.phone);
  if (!client) return { ok: false, error: "Informe o nome!" };
  if (!(phone.length === 11 || phone.length === 10)) return { ok: false, error: "Informe o WhatsApp com DDD!" };
  const reqItems = Array.isArray(p.items) ? p.items : [];
  if (!reqItems.length || reqItems.length > 40) return { ok: false, error: "Carrinho vazio." };
const endereco = endereco_(p.endereco);
if (pay) { const eErr = enderecoErro_(endereco); if (eErr) return { ok: false, error: eErr }; }

  const prods = loadProducts(ss);
  const items = [];
  for (const it of reqItems) {
    const prod = prods.find(x => String(x.id) === String(it.pid));
    const qty  = Math.floor(Number(it.qty));
    const size = String(it.size || "");
    if (!prod || isHidden_(prod)) return { ok: false, error: "Um produto do carrinho não está mais disponível." };
    if (!(qty >= 1 && qty <= 50) || size.charAt(0) === "_" || !(size in prod.stock)) return { ok: false, error: "Item inválido no carrinho." };
    const price = unitPrice_(prod, mode);
    if (!(price > 0)) return { ok: false, error: `${prod.name} está sem preço.` };
    const used = items.filter(x => String(x.pid) === String(prod.id) && x.size === size).reduce((s, x) => s + x.qty, 0);
    if ((Number(prod.stock[size]) || 0) < qty + used) return { ok: false, error: `Estoque insuficiente: ${prod.name} nº ${size}.` };
    items.push({ key: prod.id + "-" + size, pid: prod.id, name: prod.name, code: prod.code, image: prod.image,
                 size: size, qty: qty, price: price, cost: Number(prod.cost) || 0 });
  }
  const total = round2_(items.reduce((s, i) => s + i.price * i.qty, 0));

  const afis = loadAfiliados(ss);
  const refCode = String(p.ref || "").toLowerCase();
  // comissão de afiliado só vale para vendas do varejo
  const afi = mode === "varejo" ? afis.find(a => a.codigo === refCode && a.ativo && a.status === "aprovado") : null;

  const now = new Date();
  const order = {
    id: now.getTime(), date: Utilities.formatDate(now, TZ, "yyyy-MM-dd"),
    dateStr: Utilities.formatDate(now, TZ, "dd/MM/yyyy, HH:mm:ss"),
    client: client, phone: phone, items: items, total: total, status: "pending",
    origin: mode === "varejo" ? "varejo" : "catalog", ref: afi ? afi.codigo : "",
    comissao: 0, comissaoPaga: false, pago: false, pagamento: {}, endereco: endereco || {}
  };

  let url = "";
  if (pay) {
    const digits = phone.replace(/\D/g, "");
    const body = {
      handle: IP_HANDLE,
      order_nsu: String(order.id),
      redirect_url: SITE_URL + (mode === "varejo" ? "/varejo" : "/") + "?pedido=" + order.id,
      webhook_url: SCRIPT_URL,
      items: items.map(i => ({ quantity: i.qty, price: Math.round(i.price * 100), description: `${i.name} nº ${i.size}`.slice(0, 120) })),
      customer: { name: client, phone_number: "+55" + (digits.length > 11 ? digits.slice(-11) : digits) }
    };
    // Endereço já vai preenchido no checkout da InfinitePay
if (endereco && endereco.cep) body.address = { cep: endereco.cep, street: endereco.rua, number: endereco.numero,
neighborhood: endereco.bairro, city: endereco.cidade, state: endereco.uf, complement: endereco.complemento || "" };
const linkOpts = { method: "post", contentType: "application/json", muteHttpExceptions: true };
let res = UrlFetchApp.fetch("https://api.checkout.infinitepay.io/links", Object.assign({ payload: JSON.stringify(body) }, linkOpts));
// Se a InfinitePay recusar o endereço, gera o link sem ele (o endereço continua salvo no pedido)
if (res.getResponseCode() >= 300 && body.address) {
delete body.address;
res = UrlFetchApp.fetch("https://api.checkout.infinitepay.io/links", Object.assign({ payload: JSON.stringify(body) }, linkOpts));
}
    let r = {};
    try { r = JSON.parse(res.getContentText()); } catch (x) {}
    if (res.getResponseCode() >= 300 || !r.url) return { ok: false, error: "Não foi possível gerar o pagamento agora. Tente de novo ou finalize pelo WhatsApp." };
    url = r.url;
    order.pagamento = { link: url, aguardando: true };
  }

  // Reserva: o estoque sai na hora do pedido e volta sozinho se não houver pagamento/confirmação no prazo
  order.pagamento = Object.assign({}, order.pagamento, { _estoque: true, _reservaAte: now.getTime() + RESERVA_HORAS * 3600e3 });
  appendOrder_(ss, order);
  mexeEstoque_(ss, order.items, -1);
  upsertCRM_(ss, order);
  return { ok: true, id: order.id, total: total, url: url, ref: order.ref, reservaAte: order.pagamento._reservaAte, reservaHoras: RESERVA_HORAS };
}

// ── ENDEREÇO DE ENTREGA (informado pelo cliente no site) ───────────────────
function endereco_(e) {
if (typeof e === "string") { try { e = JSON.parse(e); } catch (x) { e = null; } }
if (!e || typeof e !== "object") return null;
const s = (v, n) => String(v || "").trim().slice(0, n);
const o = { cep: String(e.cep || "").replace(/\D/g, "").slice(0, 8), rua: s(e.rua, 120), numero: s(e.numero, 20),
bairro: s(e.bairro, 80), cidade: s(e.cidade, 80), uf: s(e.uf, 2).toUpperCase(), complemento: s(e.complemento, 120) };
return (o.cep || o.rua) ? o : null;
}
function enderecoErro_(e) {
if (!e || e.cep.length !== 8) return "Informe o CEP de entrega.";
if (!e.rua || !e.numero || !e.bairro) return "Informe rua, número e bairro da entrega.";
if (!e.cidade || !/^[A-Z]{2}$/.test(e.uf)) return "Informe a cidade e o estado (UF) da entrega.";
return "";
}

function isHidden_(prod) { return !!(prod.stock && prod.stock._oculto); }
function unitPrice_(prod, mode) {
  if (mode === "varejo") return Number(prod.varejo) > 0 ? Number(prod.varejo) : (Number(prod.stock && prod.stock._varejo) || 0);
  const base = Number(prod.price) || 0;
  const promo = Number(prod.stock && prod.stock._promo) || 0;   // preço promocional de atacado
  return promo > 0 && promo < base ? promo : base;
}
function round2_(v) { return Math.round(v * 100) / 100; }

// ── CONFIRMAÇÃO DE PAGAMENTO (sempre conferida direto com a InfinitePay) ─────
function confirmPayment_(ss, p) {
  const nsu  = String(p.order_nsu || p.pedido || "");
  const tnsu = String(p.transaction_nsu || "");
  const slug = String(p.slug || p.invoice_slug || "");
  if (!nsu || !tnsu || !slug) return { ok: false, error: "Dados do pagamento incompletos." };

  const sh = ss.getSheetByName("Pedidos");
  const rows = sh.getDataRange().getValues();
  const hdr = rows[0].map(h => String(h).trim());
  const iId = hdr.indexOf("id");
  let rowIdx = -1;
  for (let i = 1; i < rows.length; i++) if (String(rows[i][iId]) === nsu) { rowIdx = i; break; }
  if (rowIdx < 0) return { ok: false, error: "Pedido não encontrado." };
  const order = rowToOrder_(hdr, rows[rowIdx]);
  if (order.pago) return { ok: true, paid: true, order: publicOrder_(order) };
  const expirado = !!(order.pagamento && order.pagamento._expirado);
  if (order.status === "cancelled" && !expirado) return { ok: false, error: "Pedido cancelado." };

  const res = UrlFetchApp.fetch("https://api.checkout.infinitepay.io/payment_check", {
    method: "post", contentType: "application/json", muteHttpExceptions: true,
    payload: JSON.stringify({ handle: IP_HANDLE, order_nsu: nsu, transaction_nsu: tnsu, slug: slug }) });
  let r = {};
  try { r = JSON.parse(res.getContentText()); } catch (x) {}
  const paidCents = Number(r.paid_amount || r.amount || 0);
  const totalCents = Math.round(order.total * 100);
  if (!(r.success && r.paid) || paidCents < totalCents) return { ok: true, paid: false };

  // Pago: confirma, baixa estoque (se o Admin ainda não baixou), calcula comissão, atualiza cliente
  const afi = order.ref ? loadAfiliados(ss).find(a => a.codigo === order.ref) : null;
  const ant = order.pagamento || {};
  const jaBaixou = estoqueBaixado_(order);
  const jaConfirmado = order.status === "confirmed";
  order.status = "confirmed";
  order.pago = true;
  order.comissao = afi ? round2_(order.total * (Number(afi.comissao) || 0) / 100) : 0;
  order.pagamento = {
    _estoque: true, _etapa: ant._etapa || "", _reaberto: expirado || undefined,
    transaction_nsu: tnsu, slug: slug, receipt_url: String(p.receipt_url || ""),
    metodo: String(r.capture_method || p.capture_method || ""), parcelas: Number(r.installments || 1),
    valorPago: paidCents / 100, pagoEm: Utilities.formatDate(new Date(), TZ, "dd/MM/yyyy, HH:mm:ss")
  };
  sh.getRange(rowIdx + 1, 1, 1, H_ORD.length).setValues([orderRow_(order)]);
  if (!jaBaixou) mexeEstoque_(ss, order.items, -1);
  const crm = jaConfirmado ? null : ss.getSheetByName("CRM");
  if (crm) {
    const cr = crm.getDataRange().getValues();
    for (let i = 1; i < cr.length; i++) if (samePhone_(cr[i][2], order.phone)) {
      crm.getRange(i + 1, 4, 1, 2).setValues([[Number(cr[i][3] || 0) + 1, Math.max(0, Number(cr[i][4] || 1) - 1)]]);
      break;
    }
  }
  return { ok: true, paid: true, order: publicOrder_(order) };
}
function publicOrder_(o) {
  return { id: o.id, client: o.client, total: o.total, endereco: o.endereco || {}, items: o.items.map(i => ({ name: i.name, size: i.size, qty: i.qty, price: i.price })) };
}
// Ajusta o estoque na planilha. sinal -1 baixa, +1 devolve.
function mexeEstoque_(ss, items, sinal) {
  const sh = ss.getSheetByName("Produtos");
  const rows = sh.getDataRange().getValues();
  const hdr = rows[0].map(h => String(h).trim().toLowerCase());
  const iId = hdr.indexOf("id"), iSt = hdr.indexOf("stock");
  (items || []).forEach(it => {
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][iId]) !== String(it.pid || it.productId)) continue;
      let st = {};
      try { st = typeof rows[i][iSt] === "string" ? JSON.parse(rows[i][iSt]) : (rows[i][iSt] || {}); } catch (x) {}
      if (st[it.size] !== undefined) st[it.size] = Math.max(0, (Number(st[it.size]) || 0) + sinal * (Number(it.qty) || 0));
      rows[i][iSt] = JSON.stringify(st);
      sh.getRange(i + 1, iSt + 1).setValue(rows[i][iSt]);
      break;
    }
  });
}
// Pedidos antigos não têm a marca: confirmado = estoque já baixado
function estoqueBaixado_(o) {
  const v = (o.pagamento || {})._estoque;
  return v === undefined || v === "" ? o.status === "confirmed" : !!v;
}

// ── RESERVA DE ESTOQUE (48 h) ────────────────────────────────────────────────
function expiraReservasCache_(ss) {
  const c = CacheService.getScriptCache();
  if (c.get("reservas_ok")) return;
  c.put("reservas_ok", "1", 300);   // confere no máximo a cada 5 minutos
  try { withLock_(() => expiraReservas_(ss)); } catch (x) {}
}
// Pedido aguardando, sem pagamento e com a reserva vencida: cancela e devolve o estoque.
function expiraReservas_(ss) {
  const sh = ss.getSheetByName("Pedidos");
  if (!sh) return 0;
  const rows = sh.getDataRange().getValues();
  const hdr = rows[0].map(h => String(h).trim());
  const agora = Date.now();
  let n = 0;
  for (let i = 1; i < rows.length; i++) {
    const o = rowToOrder_(hdr, rows[i]);
    const pg = o.pagamento || {};
    if (o.status !== "pending" || o.pago || !pg._estoque || !(Number(pg._reservaAte) > 0) || agora <= Number(pg._reservaAte)) continue;
    o.status = "cancelled";
    o.pagamento = Object.assign({}, pg, { _estoque: false, _expirado: true, aguardando: false,
      _expiradoEm: Utilities.formatDate(new Date(), TZ, "dd/MM/yyyy, HH:mm") });
    sh.getRange(i + 1, 1, 1, H_ORD.length).setValues([orderRow_(o)]);
    mexeEstoque_(ss, o.items, +1);
    n++;
  }
  return n;
}
// Ações do Admin que mexem no estoque de um pedido, sempre na planilha (nunca com cópia velha do painel).
function pedidoEstoque_(ss, id, acao) {
  const sh = ss.getSheetByName("Pedidos");
  const rows = sh.getDataRange().getValues();
  const hdr = rows[0].map(h => String(h).trim());
  const iId = hdr.indexOf("id");
  let r = -1;
  for (let i = 1; i < rows.length; i++) if (String(rows[i][iId]) === String(id)) { r = i; break; }
  if (r < 0) return { ok: false, error: "Pedido não encontrado na planilha." };
  const o = rowToOrder_(hdr, rows[r]);
  const pg = o.pagamento || {};
  const baixado = estoqueBaixado_(o);
  if (acao === "confirmar") {
    if (o.status === "cancelled" && !pg._expirado) return { ok: false, error: "Pedido cancelado." };
    if (o.status === "confirmed") return { ok: true, order: o, products: loadProducts(ss) };
    if (!baixado) mexeEstoque_(ss, o.items, -1);
    const reaberto = o.status === "cancelled";
    o.status = "confirmed";
    o.pagamento = Object.assign({}, pg, { _estoque: true, _reaberto: reaberto || pg._reaberto || undefined });
    if (o.ref && !(Number(o.comissao) > 0)) {
      const afi = loadAfiliados(ss).find(a => a.codigo === o.ref);
      if (afi) o.comissao = round2_(o.total * (Number(afi.comissao) || 0) / 100);
    }
    const crm = ss.getSheetByName("CRM");
    if (crm) {
      const cr = crm.getDataRange().getValues();
      for (let i = 1; i < cr.length; i++) if (samePhone_(cr[i][2], o.phone)) {
        crm.getRange(i + 1, 4, 1, 3).setValues([[Number(cr[i][3] || 0) + 1, Math.max(0, Number(cr[i][4] || 1) - 1), o.date]]);
        break;
      }
    }
  } else if (acao === "cancelar") {
    if (o.pago) return { ok: false, error: "Pedido já pago não pode ser cancelado aqui." };
    if (baixado) mexeEstoque_(ss, o.items, +1);
    o.status = "cancelled";
    o.pagamento = Object.assign({}, pg, { _estoque: false });
  } else if (acao === "reservar") {   // pedido manual criado no painel
    if (o.status !== "pending") return { ok: true, order: o, products: loadProducts(ss) };
    if (!baixado) mexeEstoque_(ss, o.items, -1);
    o.pagamento = Object.assign({}, pg, { _estoque: true, _reservaAte: Number(pg._reservaAte) || (Date.now() + RESERVA_HORAS * 3600e3) });
  } else return { ok: false, error: "Ação inválida." };
  sh.getRange(r + 1, 1, 1, H_ORD.length).setValues([orderRow_(o)]);
  return { ok: true, order: o, products: loadProducts(ss) };
}

// ── LOAD ────────────────────────────────────────────────────────────────────
function readSheet_(ss, name) {
  const sh = ss.getSheetByName(name);
  if (!sh) return null;
  const rows = sh.getDataRange().getValues();
  if (rows.length < 2) return { hdr: rows[0] ? rows[0].map(h => String(h).trim()) : [], rows: [] };
  return { hdr: rows[0].map(h => String(h).trim()), rows: rows.slice(1).filter(r => r[0] !== "" && r[0] !== null && r[0] !== undefined) };
}
function rowObj_(hdr, r) { const o = {}; hdr.forEach((h, i) => { o[h.toLowerCase()] = r[i]; }); return o; }
function parseJ_(v, d) { if (typeof v !== "string") return v || d; try { return JSON.parse(v); } catch (e) { return d; } }
// A planilha transforma "2026-10-28" em data; aqui volta sempre para o texto aaaa-mm-dd
function dataISO_(v) {
  if (v instanceof Date && !isNaN(v)) return Utilities.formatDate(v, TZ, "yyyy-MM-dd");
  const s = String(v || "");
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[0];
  const d = new Date(s);
  return isNaN(d) ? s : Utilities.formatDate(d, TZ, "yyyy-MM-dd");
}
function bool_(v) { return v === true || v === "true" || v === "TRUE"; }

function loadProducts(ss) {
  const t = readSheet_(ss, "Produtos");
  if (!t) return [];
  return t.rows.map(r => {
    const o = rowObj_(t.hdr, r);
    return {
      id:       String(o.id   || ""),
      code:     String(o.code || ""),
      gender:   String(o.gender || "Feminino"),
      name:     String(o.name  || ""),
      desc:     String(o.desc  || ""),
      price:    Number(o.price || 0),
      cost:     Number(o.cost  || 0),
      image:    String(o.image || ""),
      featured: bool_(o.featured),
      varejo:   Number(o.varejo || 0),
      stock:    parseJ_(o.stock, {})
    };
  });
}

function rowToOrder_(hdr, r) {
  const o = rowObj_(hdr, r);
  return {
    id:      o.id,
    date:    dataISO_(o.date),
    dateStr: String(o.datestr || ""),
    client:  String(o.client  || ""),
    phone:   String(o.phone   || ""),
    items:   parseJ_(o.items, []),
    total:   Number(o.total   || 0),
    status:  String(o.status  || "pending"),
    origin:  String(o.origin  || "catalog"),
    ref:     String(o.ref     || ""),
    comissao: Number(o.comissao || 0),
    comissaoPaga: bool_(o.comissaopaga),
    pago:    bool_(o.pago),
    pagamento: parseJ_(o.pagamento, {}),
endereco: parseJ_(o.endereco, {})
  };
}
function loadOrders(ss) {
  const t = readSheet_(ss, "Pedidos");
  return t ? t.rows.map(r => rowToOrder_(t.hdr, r)) : [];
}

function loadCRM(ss) {
  const t = readSheet_(ss, "CRM");
  if (!t) return [];
  return t.rows.map(r => {
    const o = rowObj_(t.hdr, r);
    return {
      id:        o.id,
      name:      String(o.name      || ""),
      phone:     String(o.phone     || ""),
      orders:    Number(o.orders    || 0),
      pending:   Number(o.pending   || 0),
      lastOrder: String(o.lastorder || ""),
      since:     String(o.since     || "")
    };
  });
}

function loadAfiliados(ss) {
  const t = readSheet_(ss, "Afiliados");
  if (!t) return [];
  return t.rows.map(r => {
    const o = rowObj_(t.hdr, r);
    return {
      codigo:   String(o.codigo || "").toLowerCase(),
      nome:     String(o.nome || ""),
      whatsapp: String(o.whatsapp || ""),
      pix:      String(o.pix || ""),
      comissao: Number(o.comissao || 0),
      ativo:    o.ativo === "" || o.ativo === undefined ? true : bool_(o.ativo),
      criado:   String(o.criado || ""),
      chave:    String(o.chave || ""),
      status:   ["pendente", "recusado"].indexOf(String(o.status || "")) >= 0 ? String(o.status) : "aprovado",
      instagram: String(o.instagram || ""),
      cidade:   String(o.cidade || ""),
      aceite:   String(o.aceite || "")
    };
  });
}

// ── SAVE ────────────────────────────────────────────────────────────────────
function writeAll_(ss, name, headers, rows) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const data = [headers].concat(rows);
  sh.clearContents();
  sh.getRange(1, 1, data.length, headers.length).setValues(data);
}
function ensureHeader_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const cur = sh.getLastRow() > 0 ? sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(String) : [];
  if (cur.join("|") !== headers.join("|")) {
    // Reescreve no formato novo, preservando os dados existentes
    if (name === "Pedidos") writeAll_(ss, name, headers, loadOrders(ss).map(orderRow_));
    else sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  return ss.getSheetByName(name);
}

// base = estoque que o painel tinha ao carregar. Com base, só a DIFERENÇA feita no painel é aplicada
// sobre o estoque atual da planilha (pedidos e reservas feitos enquanto o painel estava aberto não se perdem).
function saveProducts(ss, products, base) {
  const costs = {}, atual = {};
  loadProducts(ss).forEach(x => { costs[String(x.id)] = x.cost; atual[String(x.id)] = x.stock || {}; });
  if (base && typeof base === "object") products.forEach(p => {
    const b = base[String(p.id)], a = atual[String(p.id)];
    if (!b || !a || !p.stock) return;
    Object.keys(p.stock).forEach(k => {
      if (k.charAt(0) === "_") return;
      const loc = Number(p.stock[k]) || 0, bb = Number(b[k]) || 0, aa = a[k] === undefined ? bb : (Number(a[k]) || 0);
      p.stock[k] = Math.max(0, aa + (loc - bb));
    });
  });
  products.forEach(p => { if (p.cost === undefined || p.cost === null || p.cost === "") p.cost = costs[String(p.id)] || 0; });
  writeAll_(ss, "Produtos", H_PROD, products.map(p => [
    p.id || "", p.code || "", p.gender || "Feminino", p.name || "", p.desc || "",
    Number(p.price || 0), Number(p.cost || 0), p.image || "", p.featured ? true : false,
    JSON.stringify(p.stock || {}), Number(p.varejo || 0)
  ]));
}

function orderRow_(o) {
  return [
    o.id || "", o.date || "", o.dateStr || "", o.client || "", o.phone || "",
    JSON.stringify(o.items || []), Number(o.total || 0), o.status || "pending", o.origin || "catalog",
    o.ref || "", Number(o.comissao || 0), o.comissaoPaga ? true : false, o.pago ? true : false,
    JSON.stringify(o.pagamento || {}),
JSON.stringify(o.endereco || {})
  ];
}
function appendOrder_(ss, order) {
  const sh = ensureHeader_(ss, "Pedidos", H_ORD);
  // pedidos novos ficam no topo, como no painel
  if (sh.getLastRow() >= 2) { sh.insertRowBefore(2); sh.getRange(2, 1, 1, H_ORD.length).setValues([orderRow_(order)]); }
  else sh.getRange(2, 1, 1, H_ORD.length).setValues([orderRow_(order)]);
}

// O Admin manda a lista inteira. Mesclamos com a planilha para não perder
// pedidos criados ou pagos enquanto o painel estava aberto.
function saveOrders(ss, orders, ajustaEstoque) {
  const server = loadOrders(ss);
  const byId = {};
  server.forEach(o => { byId[String(o.id)] = o; });
  const seen = {};
  const merged = orders.map(o => {
    const k = String(o.id); seen[k] = true;
    const s = byId[k];
    if (s && s.pago && !o.pago) return Object.assign({}, s, { comissaoPaga: !!o.comissaoPaga || s.comissaoPaga });
    if (s) {
      // Marcas de estoque são do servidor; a etapa (_etapa) e o resto vêm do painel
      const sp = s.pagamento || {};
      o.pagamento = Object.assign({}, o.pagamento || {}, { _estoque: sp._estoque, _reservaAte: sp._reservaAte, _expirado: sp._expirado, _reaberto: sp._reaberto });
      const de = s.status, para = o.status, baixado = estoqueBaixado_(s);
      if (de !== para) {
        if (para === "pending") o.status = de;                                // cópia velha do painel não volta o pedido
        else if (de === "cancelled" && !sp._expirado) o.status = de;           // cancelado continua cancelado
        else if (para === "confirmed") {                                       // confirmou por fora do pedidoEstoque_
          if (!baixado && ajustaEstoque) mexeEstoque_(ss, o.items, -1);
          o.pagamento._estoque = true;
          if (de === "cancelled") o.pagamento._reaberto = true;
        } else if (para === "cancelled") {                                     // cancelou: devolve o que estava reservado
          if (baixado && ajustaEstoque) mexeEstoque_(ss, o.items, +1);
          o.pagamento._estoque = false;
        }
      }
    }
    if (s && s.comissaoPaga) o.comissaoPaga = true;   // pago por saque não volta atrás
    if (s && s.pagamento && s.pagamento.link && !(o.pagamento && o.pagamento.link)) o.pagamento = Object.assign({}, s.pagamento, o.pagamento, { link: s.pagamento.link });
if (s && s.endereco && s.endereco.cep && !(o.endereco && o.endereco.cep)) o.endereco = s.endereco; // endereço nunca se perde
    return o;
  });
  const missing = server.filter(o => !seen[String(o.id)]);
  writeAll_(ss, "Pedidos", H_ORD, missing.concat(merged).map(orderRow_));
}

function upsertCRM_(ss, order) {
  let sh = ss.getSheetByName("CRM");
  if (!sh) { writeAll_(ss, "CRM", H_CRM, []); sh = ss.getSheetByName("CRM"); }
  const rows = sh.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (samePhone_(rows[i][2], order.phone)) {
      // Vínculo pelo celular: mantém o nome do cadastro (só preenche se estiver vazio)
      if (!String(rows[i][1] || "").trim()) sh.getRange(i + 1, 2).setValue(order.client);
      sh.getRange(i + 1, 5, 1, 2).setValues([[Number(rows[i][4] || 0) + 1, order.date]]);
      return;
    }
  }
  sh.appendRow([order.id + Math.random(), order.client, order.phone, 0, 1, order.date, order.date]);
}
function saveCRM(ss, crm) {
  const server = loadCRM(ss);
  const phones = {};
  crm.forEach(c => { phones[phoneKey_(c.phone) || String(c.phone)] = true; });
  const all = crm.concat(server.filter(c => !phones[phoneKey_(c.phone) || String(c.phone)]));
  writeAll_(ss, "CRM", H_CRM, all.map(c => [
    c.id || "", c.name || "", c.phone || "", Number(c.orders || 0), Number(c.pending || 0), c.lastOrder || "", c.since || ""
  ]));
}

function novaChave__() { return Utilities.getUuid().replace(/-/g, "").slice(0, 24); }
function afiRow_(a, chave) {
  const st = ["pendente", "recusado"].indexOf(a.status) >= 0 ? a.status : "aprovado";
  return [String(a.codigo || "").toLowerCase(), a.nome || "", a.whatsapp || "", a.pix || "", Number(a.comissao || 0),
          st === "aprovado" && a.ativo !== false, a.criado || "", chave || novaChave__(),
          st, a.instagram || "", a.cidade || "", a.aceite || ""];
}
// O Admin manda a lista inteira. Quem se cadastrou pelo link enquanto o painel
// estava aberto ainda não está nessa lista: é mantido, nunca apagado.
function saveAfiliados(ss, afis) {
  const server = loadAfiliados(ss);
  const byCod = {}; server.forEach(a => { byCod[a.codigo] = a; });
  const vistos = {}, usados = {};
  const rows = afis.map(a => {
    const cod = String(a.codigo || "").toLowerCase();
    const s = byCod[cod];
    // mesmo código mas outra pessoa (cadastro novo do link): não herda a chave dela
    const outra = s && s.whatsapp && a.whatsapp && phoneKey_(s.whatsapp) !== phoneKey_(a.whatsapp);
    if (s && !outra) vistos[cod] = true;
    usados[cod] = true;
    // a chave do painel nunca vem do site: preserva a da planilha ou cria uma nova
    return afiRow_(a, s && !outra ? s.chave : "");
  });
  server.filter(a => !vistos[a.codigo]).forEach(a => {
    let c = a.codigo, n = 2;
    while (usados[c]) c = a.codigo + (n++);
    usados[c] = true;
    rows.push(afiRow_(Object.assign({}, a, { codigo: c }), a.chave));
  });
  writeAll_(ss, "Afiliados", H_AFI, rows);
}
function ensureChaves_(ss) {
  const afis = loadAfiliados(ss);
  if (afis.some(a => !a.chave)) { saveAfiliados(ss, afis); return loadAfiliados(ss); }
  return afis;
}
function novaChave_(ss, codigo) {
  const afis = loadAfiliados(ss);
  const a = afis.find(x => x.codigo === String(codigo || "").toLowerCase());
  if (!a) return { ok: false, error: "Afiliado não encontrado." };
  a.chave = "";
  writeAll_(ss, "Afiliados", H_AFI, afis.map(x => afiRow_(x, x.chave)));
  return { ok: true, afiliados: loadAfiliados(ss) };
}

// ── CLIQUES NOS LINKS DOS AFILIADOS ─────────────────────────────────────────
// Uma linha por afiliado por dia. O site conta no máximo 1 clique por aparelho por dia.
function registraClique_(ss, ref) {
  const cod = String(ref || "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 30);
  if (!cod) return { ok: false };
  const cache = CacheService.getScriptCache();
  const hora = Number(cache.get("clq_hora") || 0);
  if (hora >= 3000) return { ok: false };                       // trava contra robôs
  const a = loadAfiliados(ss).find(x => x.codigo === cod);
  if (!a || a.status !== "aprovado" || !a.ativo) return { ok: false };
  cache.put("clq_hora", String(hora + 1), 3600);
  return withLock_(() => {
    const sh = ensureHeader_(ss, "Cliques", H_CLQ);
    const hoje = Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd");
    const rows = sh.getDataRange().getValues();
    for (let i = rows.length - 1; i >= 1 && i >= rows.length - 400; i--) {   // dias recentes ficam no fim
      if (String(rows[i][0]) === cod && dataISO_(rows[i][1]) === hoje) {
        sh.getRange(i + 1, 3).setValue(Number(rows[i][2] || 0) + 1);
        return { ok: true };
      }
    }
    sh.appendRow([cod, hoje, 1]);
    return { ok: true };
  });
}
function loadCliques_(ss) {
  const t = readSheet_(ss, "Cliques");
  if (!t) return [];
  return t.rows.map(r => ({ codigo: String(r[0]), data: dataISO_(r[1]), cliques: Number(r[2] || 0) }));
}
function resumoCliques_(ss, so) {
  const ini = Utilities.formatDate(new Date(Date.now() - 29 * 864e5), TZ, "yyyy-MM-dd");
  const out = {};
  loadCliques_(ss).forEach(c => {
    if (so && c.codigo !== so) return;
    const x = out[c.codigo] || (out[c.codigo] = { total: 0, d30: 0 });
    x.total += c.cliques;
    if (c.data >= ini) x.d30 += c.cliques;
  });
  return out;
}

// ── CADASTRO PÚBLICO DE AFILIADOS (/seja-afiliado) ──────────────────────────
function comissaoPadrao_() {
  const v = Number(PropertiesService.getScriptProperties().getProperty("COMISSAO_PADRAO"));
  return v > 0 && v <= 50 ? v : COMISSAO_PADRAO;
}
// texto limpo: sem quebras, sem fórmula de planilha (=, +, -, @ no início)
function limpo_(v, max) {
  return String(v || "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().replace(/^[=+\-@]+/, "").slice(0, max);
}
function slugAfi_(nome, afis) {
  const base = String(nome).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 16) || "afiliado";
  let c = base, n = 2;
  while (afis.some(a => a.codigo === c)) c = base + (n++);
  return c;
}
function cadastroAfiliado_(ss, p) {
  if (String(p.site || "")) return { ok: true };           // robô preencheu o campo escondido
  const cache = CacheService.getScriptCache();
  const hora = Number(cache.get("cad_hora") || 0);
  if (hora >= 30) return { ok: false, error: "Muitos cadastros agora. Tente de novo em alguns minutos." };

  const nome = limpo_(p.nome, 60);
  const phone = phoneKey_(p.whatsapp);
  const pix = String(p.pix || "").replace(/\s+/g, " ").trim().replace(/^[=@]+/, "").slice(0, 80);   // Pix de telefone pode começar com +
  const insta = limpo_(p.instagram, 40).replace(/^@+/, "").replace(/[^A-Za-z0-9._]/g, "");
  const cidade = limpo_(p.cidade, 50);
  if (nome.length < 5 || nome.indexOf(" ") < 0) return { ok: false, error: "Informe seu nome completo." };
  if (!/^\d{2}9\d{8}$/.test(phone)) return { ok: false, error: "Informe um WhatsApp válido com DDD." };
  if (pix.length < 5) return { ok: false, error: "Informe sua chave Pix." };
  if (!cidade) return { ok: false, error: "Informe sua cidade." };
  if (!bool_(p.aceite)) return { ok: false, error: "É preciso aceitar as regras do programa." };
  if (cache.get("cad_" + phone)) return { ok: false, error: "Recebemos seu cadastro há pouco. Aguarde nosso contato no WhatsApp." };

  const afis = loadAfiliados(ss);
  const ja = afis.find(a => samePhone_(a.whatsapp, phone));
  if (ja) {
    if (ja.status === "pendente") return { ok: false, error: "Seu cadastro já está em análise. Você vai receber a resposta no WhatsApp." };
    return { ok: false, error: "Este WhatsApp já está cadastrado no programa. Fale com a loja." };
  }
  const agora = Utilities.formatDate(new Date(), TZ, "dd/MM/yyyy, HH:mm:ss");
  const novo = { codigo: slugAfi_(nome, afis), nome: nome, whatsapp: phone, pix: pix, comissao: comissaoPadrao_(),
                 ativo: false, criado: Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd"), status: "pendente",
                 instagram: insta, cidade: cidade, aceite: agora };
  const sh = ensureHeader_(ss, "Afiliados", H_AFI);   // cabeçalho novo antes de acrescentar a linha
  sh.appendRow(afiRow_(novo, ""));
  cache.put("cad_hora", String(hora + 1), 3600);
  cache.put("cad_" + phone, "1", 600);
  try {
    const email = Session.getEffectiveUser().getEmail();
    if (email) MailApp.sendEmail(email, "Novo cadastro de afiliado: " + nome,
      `${nome} quer ser afiliado(a) da Glamour Shoes.\n\nWhatsApp: ${phone}\nCidade: ${cidade}\nInstagram: ${insta ? "@" + insta : "não informado"}\n\nAprove ou recuse em ${SITE_URL} > Admin > Afiliados.`);
  } catch (e) {}
  return { ok: true };
}

// ── PAINEL DO AFILIADO E SAQUES ─────────────────────────────────────────────
function loadSaques(ss) {
  const t = readSheet_(ss, "Saques");
  if (!t) return [];
  return t.rows.map(r => {
    const o = rowObj_(t.hdr, r);
    return { id: String(o.id), codigo: String(o.codigo || ""), nome: String(o.nome || ""), valor: Number(o.valor || 0),
             pix: String(o.pix || ""), status: String(o.status || "solicitado"), solicitadoEm: String(o.solicitadoem || ""),
             atualizadoEm: String(o.atualizadoem || ""), pedidos: parseJ_(o.pedidos, []), obs: String(o.obs || "") };
  });
}
function saveSaques_(ss, saques) {
  writeAll_(ss, "Saques", H_SAQ, saques.map(q => [q.id, q.codigo, q.nome, q.valor, q.pix, q.status, q.solicitadoEm,
    q.atualizadoEm || "", JSON.stringify(q.pedidos || []), q.obs || ""]));
}
function comissaoDe_(o, a) { return Number(o.comissao) || round2_(o.total * (Number(a.comissao) || 0) / 100); }
function liberado_(o) {
  const d = new Date(String(o.date) + "T12:00:00");
  return !isNaN(d) && (Date.now() - d.getTime()) >= DIAS_LIBERACAO * 864e5;
}
function resumoAfiliado_(ss, a) {
  const saques = loadSaques(ss).filter(q => q.codigo === a.codigo);
  const emSaque = {};
  saques.filter(q => q.status === "solicitado" || q.status === "aprovado").forEach(q => q.pedidos.forEach(id => { emSaque[String(id)] = q.id; }));
  const ords = loadOrders(ss).filter(o => o.ref === a.codigo && o.status === "confirmed");
  const vendas = ords.map(o => {
    const com = comissaoDe_(o, a);
    let situacao = o.comissaoPaga ? "recebida" : emSaque[String(o.id)] ? "em_saque" : liberado_(o) ? "disponivel" : "a_liberar";
    return { id: String(o.id), data: o.date, itens: o.items.reduce((s, i) => s + (Number(i.qty) || 0), 0), total: o.total, comissao: com, situacao: situacao };
  });
  const soma = sit => round2_(vendas.filter(v => v.situacao === sit).reduce((s, v) => s + v.comissao, 0));
  return { vendas: vendas, saques: saques, disponivel: soma("disponivel"), aLiberar: soma("a_liberar"),
           emSaque: soma("em_saque"), recebido: soma("recebida"),
           faturado: round2_(vendas.reduce((s, v) => s + v.total, 0)) };
}
function achaAfiliado_(ss, chave) {
  if (!chave || !/^[a-f0-9]{24}$/.test(String(chave))) return null;
  return loadAfiliados(ss).find(a => a.chave === String(chave)) || null;
}
function afiliadoPainel_(ss, chave) {
  const a = achaAfiliado_(ss, chave);
  if (!a) return { ok: false, error: "Link inválido. Peça um novo link para a loja." };
  if (a.status !== "aprovado") return { ok: false, error: a.status === "pendente" ? "Seu cadastro ainda está em análise. Aguarde nosso contato no WhatsApp." : "Cadastro não aprovado. Fale com a loja." };
  const r = resumoAfiliado_(ss, a);
  return { ok: true, afiliado: { nome: a.nome, codigo: a.codigo, comissao: a.comissao, pix: a.pix, ativo: a.ativo },
           link: SITE_URL + "/varejo?ref=" + a.codigo, diasLiberacao: DIAS_LIBERACAO, saqueMinimo: SAQUE_MINIMO,
           vendas: r.vendas.sort((x, y) => String(y.id).localeCompare(String(x.id))),
           saques: r.saques.map(q => ({ id: q.id, valor: q.valor, status: q.status, solicitadoEm: q.solicitadoEm, atualizadoEm: q.atualizadoEm, obs: q.obs })).reverse(),
           disponivel: r.disponivel, aLiberar: r.aLiberar, emSaque: r.emSaque, recebido: r.recebido, faturado: r.faturado,
           cliques: resumoCliques_(ss, a.codigo)[a.codigo] || { total: 0, d30: 0 },
           pedidos30: loadOrders(ss).filter(o => o.ref === a.codigo && o.status !== "cancelled" &&
             String(o.date) >= Utilities.formatDate(new Date(Date.now() - 29 * 864e5), TZ, "yyyy-MM-dd")).length };
}
function solicitarSaque_(ss, chave) {
  const a = achaAfiliado_(ss, chave);
  if (!a || a.status !== "aprovado" || !a.ativo) return { ok: false, error: "Link inválido ou afiliado inativo." };
  if (!a.pix) return { ok: false, error: "Sua chave Pix não está cadastrada. Fale com a loja." };
  const r = resumoAfiliado_(ss, a);
  if (r.saques.some(q => q.status === "solicitado" || q.status === "aprovado")) return { ok: false, error: "Você já tem um saque em andamento." };
  if (r.disponivel < SAQUE_MINIMO) return { ok: false, error: `O saque mínimo é de R$ ${SAQUE_MINIMO},00.` };
  const now = Utilities.formatDate(new Date(), TZ, "dd/MM/yyyy, HH:mm:ss");
  const saques = loadSaques(ss);
  const q = { id: String(Date.now()), codigo: a.codigo, nome: a.nome, valor: r.disponivel, pix: a.pix, status: "solicitado",
              solicitadoEm: now, atualizadoEm: now, pedidos: r.vendas.filter(v => v.situacao === "disponivel").map(v => v.id), obs: "" };
  saques.push(q);
  saveSaques_(ss, saques);
  return { ok: true, saque: { id: q.id, valor: q.valor } };
}
function saqueStatus_(ss, id, status, obs) {
  const ok = ["aprovado", "pago", "recusado"];
  if (ok.indexOf(status) < 0) return { ok: false, error: "Status inválido." };
  const saques = loadSaques(ss);
  const q = saques.find(x => x.id === String(id));
  if (!q) return { ok: false, error: "Saque não encontrado." };
  if (q.status === "pago" || q.status === "recusado") return { ok: false, error: "Este saque já foi finalizado." };
  q.status = status;
  q.atualizadoEm = Utilities.formatDate(new Date(), TZ, "dd/MM/yyyy, HH:mm:ss");
  if (obs !== undefined) q.obs = String(obs || "").slice(0, 200);
  if (status === "pago") {
    // marca a comissão dos pedidos incluídos como paga
    const sh = ss.getSheetByName("Pedidos");
    const rows = sh.getDataRange().getValues();
    const hdr = rows[0].map(h => String(h).trim());
    const iId = hdr.indexOf("id"), iCP = hdr.indexOf("comissaoPaga");
    const set = {}; q.pedidos.forEach(x => { set[String(x)] = true; });
    for (let i = 1; i < rows.length; i++) if (set[String(rows[i][iId])]) sh.getRange(i + 1, iCP + 1).setValue(true);
  }
  saveSaques_(ss, saques);
  return { ok: true, saques: loadSaques(ss) };
}


// ── CREDIÁRIO (VENDAS A PRAZO) ───────────────────────────────────────────────
function loadCrediario_(ss) {
  const t = readSheet_(ss, "Crediario");
  if (!t) return [];
  return t.rows.map(r => {
    const o = rowObj_(t.hdr, r);
    return { id: String(o.id), nome: String(o.nome || ""), phone: String(o.phone || ""), descricao: String(o.descricao || ""),
             pedido: String(o.pedido || ""), total: Number(o.total || 0), entrada: Number(o.entrada || 0),
             entradaForma: String(o.entradaforma || ""), criado: dataISO_(o.criado), multa: Number(o.multa || 0),
             juros: Number(o.juros || 0), periodicidade: String(o.periodicidade || "mensal"), cancelado: bool_(o.cancelado),
             canceladoEm: o.canceladoem ? dataISO_(o.canceladoem) : "", obs: String(o.obs || ""),
             parcelas: parseJ_(o.parcelas, []), contatos: parseJ_(o.contatos, []),
             cliente: parseJ_(o.cliente, null), avalista: parseJ_(o.avalista, null), promissorias: parseJ_(o.promissorias, []) };
  });
}
function statusCred_(c) {
  if (c.cancelado) return "cancelado";
  const aberta = (c.parcelas || []).some(p => (Number(p.valor) || 0) - (p.pagamentos || []).reduce((s, x) => s + (Number(x.valor) || 0), 0) > 0.004);
  return aberta ? "aberto" : "quitado";
}
function saveCrediario_(ss, lista) {
  // data em texto ('aaaa-mm-dd) para a planilha não converter
  writeAll_(ss, "Crediario", H_CRED, lista.map(c => [String(c.id), c.nome || "", "'" + String(c.phone || ""), c.descricao || "", String(c.pedido || ""),
    Number(c.total) || 0, Number(c.entrada) || 0, c.entradaForma || "", c.criado || "", Number(c.multa) || 0, Number(c.juros) || 0,
    c.periodicidade || "mensal", statusCred_(c), !!c.cancelado, c.canceladoEm || "", c.obs || "",
    JSON.stringify(c.parcelas || []), JSON.stringify(c.contatos || []),
    c.cliente ? JSON.stringify(c.cliente) : "", c.avalista ? JSON.stringify(c.avalista) : "", JSON.stringify(c.promissorias || [])]));
}


// ── COMPRAS DAS FÁBRICAS (INVESTIMENTO EM ESTOQUE) ───────────────────────────
function loadCompras_(ss) {
  const t = readSheet_(ss, "Compras");
  if (!t) return [];
  return t.rows.map(r => {
    const o = rowObj_(t.hdr, r);
    return { id: String(o.id), data: dataISO_(o.data), fabrica: String(o.fabrica || ""), numero: String(o.numero || ""),
             pares: Number(o.pares || 0), valor: Number(o.valor || 0), frete: Number(o.frete || 0),
             forma: String(o.forma || ""), status: String(o.status || "pedido"),
             chegada: o.chegada ? dataISO_(o.chegada) : "", obs: String(o.obs || "") };
  });
}
function saveCompras_(ss, lista) {
  // datas em texto ('aaaa-mm-dd) para a planilha não converter; total = produtos + frete, só para leitura na planilha
  writeAll_(ss, "Compras", H_COMP, lista.map(c => {
    const v = Number(c.valor) || 0, f = Number(c.frete) || 0;
    return [String(c.id), "'" + String(c.data || ""), c.fabrica || "", "'" + String(c.numero || ""), Number(c.pares) || 0, v, f,
            Math.round((v + f) * 100) / 100, c.forma || "", c.status || "pedido", c.chegada ? "'" + c.chegada : "", c.obs || ""];
  }));
}


// ── VÍDEOS EM NUVEM (aba Compartilhar) ───────────────────────────────────────
function loadVideos_(ss) {
  const t = readSheet_(ss, "Videos");
  if (!t) return [];
  return t.rows.map(r => {
    const o = rowObj_(t.hdr, r);
    return { id: String(o.id), titulo: String(o.titulo || ""), link: String(o.link || ""), legenda: String(o.legenda || ""),
             produto: String(o.produto || ""), usos: String(o.usos || ""), criado: String(o.criado || "") };
  }).filter(v => v.link);
}
function saveVideos_(ss, lista) {
  // texto que começa com = + - @ viraria fórmula na planilha: guarda como texto
  const txt = v => { const t = String(v || ""); return /^[=+\-@]/.test(t) ? "'" + t : t; };
  writeAll_(ss, "Videos", H_VID, lista.map(v => [String(v.id), txt(v.titulo), txt(v.link), txt(v.legenda),
    String(v.produto || ""), v.usos || "", "'" + String(v.criado || "")]));
}
