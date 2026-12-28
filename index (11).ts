// Supabase Edge Function: order-notify
// Emails the owner the moment a patient submits payment, and again when payment is confirmed.
// Secrets needed: RESEND_API_KEY, NOTIFY_EMAIL (comma-separated allowed), WEBHOOK_SECRET
// Optional: FROM_EMAIL (default "RareMed Orders <onboarding@resend.dev>"), SITE_URL

const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const naira = (n: unknown) => "₦" + Number(n || 0).toLocaleString("en-NG");

// One layout for patient and Marketplace emails
const layout = (color: string, title: string, first: string, body: string, code: unknown, link: string, button: string, support: string) =>
  `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#0f1f3d">
      <div style="background:${color};color:#fff;padding:22px;border-radius:14px 14px 0 0">
        <div style="font-size:13px;opacity:.9">RareMed Supply</div>
        <div style="font-size:22px;font-weight:700;margin-top:6px">${title}</div></div>
      <div style="border:1px solid #e2e8f0;border-top:none;border-radius:0 0 14px 14px;padding:22px;line-height:1.7;font-size:15px">
        <p style="margin:0 0 12px">Hello ${first},</p>
        <p style="margin:0 0 16px">${body}</p>
        <p style="margin:0 0 18px;color:#64748b">Order number: <b style="color:#0f1f3d">${esc(code)}</b></p>
        <a href="${link}" style="display:inline-block;background:#1d4ed8;color:#fff;text-decoration:none;padding:13px 22px;border-radius:10px;font-weight:700">${button}</a>
        <p style="margin:22px 0 0;font-size:13px;color:#64748b">Questions? WhatsApp or call us on ${esc(support)}.</p>
      </div></div>`;

const contact = (b: any) => `Buyer: <b>${esc(b.name)}</b><br>Phone: <a href="tel:${esc(b.phone)}">${esc(b.phone)}</a><br>Address: ${esc(b.address)}`;

const replyButtons = (site: string, token: string) =>
  `<br><br>Can you supply this order?<br><br><a href="${site}/?reply=${encodeURIComponent(token)}" style="display:inline-block;background:#059669;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:700">Accept or reject order</a>`;

// Read with the service key. Used only for emails to the RareMed team.
const db = async (path: string): Promise<any[]> => {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  return r.ok ? await r.json() : [];
};
const box = (inner: string) => `<div style="background:#ecfdf5;border-radius:10px;padding:12px;margin:14px 0;font-size:14px;line-height:1.7"><b>Supplying pharmacy</b><br>${inner}</div>`;

// Greet the pharmacy by its own name. The buyer's name is never used in pharmacy emails.
async function pharmacyName(token: unknown) {
  if (!/^[\w-]+$/.test(String(token || ""))) return "Pharmacist";
  const [r] = await db(`seller_replies?select=pharmacy_id&token=eq.${token}`);
  const [p] = r ? await db(`pharmacies?select=name&id=eq.${encodeURIComponent(r.pharmacy_id)}`) : [];
  return p ? esc(p.name) : "Pharmacist";
}

async function suppliers(items: any[]) {
  const ids = items.map((i) => String(i.id || "")).filter((i) => /^[\w-]+$/.test(i));
  const prods = ids.length ? await db(`shop_products?select=id,pharmacy_id&id=in.(${ids.join(",")})`) : [];
  const phIds = [...new Set(prods.map((p) => p.pharmacy_id).filter(Boolean))];
  const phs = phIds.length ? await db(`pharmacies?select=id,name,contact,address&id=in.(${phIds.join(",")})`) : [];
  if (!phs.length) return box("No registered pharmacy is linked to these items.");
  return box(phs.map((p) => {
    const mine = items.filter((i) => prods.some((x) => String(x.id) === String(i.id) && x.pharmacy_id === p.id));
    return `<b>${esc(p.name)}</b>: ${mine.map((i) => esc(i.qty) + "× " + esc(i.name)).join(", ")}<br>Phone: ${esc(p.contact)}<br>Address: ${esc(p.address)}`;
  }).join("<br><br>"));
}

Deno.serve(async (req) => {
  if (req.headers.get("x-webhook-secret") !== Deno.env.get("WEBHOOK_SECRET")) {
    return new Response("Unauthorized", { status: 401 });
  }
  let o: any;
  try { o = await req.json(); } catch { return new Response("Bad request", { status: 400 }); }

  const paid = o.status === "paid";
  const site = Deno.env.get("SITE_URL") || "https://raremedsupply.com.ng";
  const to = (Deno.env.get("NOTIFY_EMAIL") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const from = Deno.env.get("FROM_EMAIL") || "RareMed Orders <onboarding@resend.dev>";
  const send = async (subject: string, html: string, recipients: string[] = to) => {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: recipients, subject, html }),
    });
    return new Response(await r.text(), { status: r.ok ? 200 : 502 });
  };

  // Messages to the PATIENT (status updates), sent to the email they gave when ordering
  if (o.kind === "patient") {
    const email = String(o.email || "").trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return new Response("No valid patient email", { status: 200 });
    const support = Deno.env.get("SUPPORT_PHONE") || "+234 706 848 7037";
    const first = esc(String(o.customer_name || "there").split(" ")[0]);
    const m: Record<string, { subj: string; title: string; body: string; color: string }> = {
      quote: { subj: "Your quote is ready", color: "#1d4ed8", title: "Your quote is ready",
        body: `Our pharmacist has prepared the prices for your order. Please pay <b>${naira(o.total)}</b> using the account details on the Track order page, then tap <b>"I have made the payment"</b>.` },
      notreceived: { subj: "We could not confirm your payment", color: "#b45309", title: "We could not confirm your payment",
        body: `We have not yet seen your payment of <b>${naira(o.total)}</b>. Please check the transfer and submit your payment details again on the Track order page, or contact us.` },
      submitted: { subj: "We received your payment details", color: "#1d4ed8", title: "We received your payment details",
        body: `Thank you! We have received your payment details for <b>${naira(o.total)}</b> and our team is confirming it now. We will email you as soon as it is confirmed.` },
      processing: { subj: "We are preparing your order", color: "#0ea5e9", title: "We are preparing your order",
        body: "Our pharmacy team has started processing your order and is getting your medicines ready. We will email you again when it is on its way." },
      paid: { subj: "Payment confirmed", color: "#059669", title: "Payment confirmed ✅",
        body: `Thank you! We have received your payment of <b>${naira(o.total)}</b> and our team is now preparing your order for delivery.` },
      out_for_delivery: { subj: "Your order is on the way", color: "#0ea5e9", title: "Your order is on the way 🚚",
        body: "Your medicines have left our pharmacy and are on their way to your doorstep. Please keep your phone close so our rider can reach you." },
      delivered: { subj: "Delivered. Thank you", color: "#059669", title: "Your order has been delivered 🎉",
        body: "We hope everything arrived safely. Thank you for choosing RareMed Supply. If anything is not right, please contact us and we will help." },
    };
    const key = o.status === "awaiting_payment" ? (o.old_status === "payment_submitted" ? "notreceived" : "quote") : o.status === "payment_submitted" ? "submitted" : o.status;
    const t = m[key];
    if (!t) return new Response("No message for this status", { status: 200 });
    const trackLink = `${site}/#buy`;
    const patientHtml = layout(t.color, t.title, first, t.body, o.code, trackLink, "Track my order", support);
    return await send(`${t.subj} · ${o.code}`, patientHtml, [email]);
  }

  // Seller delivery: contacts to the supplying pharmacy, code to the patient, note to owner
  if (o.kind === "seller_order" || o.kind === "patient_code" || o.kind === "owner_note") {
    const email = String(o.email || "").trim();
    if (o.kind !== "owner_note" && !email) return new Response("No email", { status: 200 });
    const [title, text] = o.kind === "seller_order"
      ? ["New order: prepare for pick-up", `<b>${esc(o.items)}</b><br><br>A delivery courier will soon be on the way for pick-up. Please prepare the order.`]
      : o.kind === "patient_code"
      ? ["Your delivery code", `Our delivery courier will bring your medicines.<br><br>Code: <b style="font-size:24px;letter-spacing:6px">${esc(o.delivery_code)}</b><br>Give it to the courier only after you have received your medicines.`]
      : o.title ? [String(o.title), esc(o.text)] : ["Seller delivery confirmed: pay the seller", "The buyer's code was entered. See the Payouts tab."];
    const extra = o.kind === "seller_order" && o.reply ? replyButtons(site, o.reply) : "";
    return await send(`${title} · ${o.code}`, layout("#059669", title, o.kind === "seller_order" ? await pharmacyName(o.reply) : esc(o.name || "Admin"), text + extra, o.code, site, "Open RareMed Supply",
      esc(Deno.env.get("SUPPORT_PHONE") || "+234 706 848 7037")), o.kind === "owner_note" ? to : [email]);
  }

  // Payment request sent to a patient
  if (o.kind === "pay_request") {
    const text = `Please pay <b>${naira(o.amount)}</b>${o.note ? " for " + esc(o.note) : ""}. Open the link below to see the account details, then tap <b>"I have made the payment"</b>.`;
    return await send(`Payment request from RareMed Supply`, layout("#1d4ed8", "Your payment request", esc(o.name), text, o.code, String(o.link), "Pay now",
      esc(Deno.env.get("SUPPORT_PHONE") || "+234 706 848 7037")), [String(o.email)]);
  }

  // Supplier details are never sent to buyers
  if (o.kind === "supplier") return new Response("Disabled", { status: 200 });

  // Marketplace orders: buying pharmacy, selling pharmacy and owner
  if (o.kind === "market") {
    const lot = `<b>${esc(o.item_name)}</b>`, amt = `<b>${naira(o.amount)}</b>`;
    const st = o.status === "awaiting_payment" && o.old_status === "payment_sent" ? "notreceived" : o.status;
    const pay = o.pay?.account_no
      ? `<br><br>Pay to: <b>${esc(o.pay.bank)}, ${esc(o.pay.account_no)}, ${esc(o.pay.account_name)}</b>. Use your order number as the reference.`
      : " The account details are under My orders in the Marketplace.";
    const all: Record<string, Record<string, [string, string, string]>> = {
      buyer: {
        awaiting_payment: ["Your lot is reserved", "#1d4ed8", `You reserved ${lot}. Please pay ${amt} into the RareMed Supply account, then tap <b>"I have paid"</b>.${pay}`],
        notreceived: ["We could not confirm your payment", "#b45309", `We have not yet seen your payment of ${amt}. Please check the transfer, then tap "I have paid" again or contact us.${pay}`],
        payment_sent: ["We received your payment details", "#1d4ed8", `We are confirming your payment of ${amt} for ${lot}.`],
        paid: ["Payment confirmed ✅", "#059669", `We have received ${amt}. Our courier will deliver ${lot}.<br><br>Your delivery code is <b style="font-size:24px;letter-spacing:6px">${esc(o.delivery_code)}</b><br>Give it to the courier only after you have received the goods.`],
        delivering: ["Your order is on the way 🚚", "#0ea5e9", `${lot} is on the way.<br><br>Your delivery code is <b style="font-size:24px;letter-spacing:6px">${esc(o.delivery_code)}</b><br>Give it to the delivery person only after you have received the goods.`],
        received: ["Your order has been delivered 🎉", "#059669", `Delivery of ${lot} is confirmed. Thank you for using the RareMed Marketplace.`],
        cancelled: ["Your order was cancelled", "#b45309", `Your order for ${lot} has been cancelled. If you already paid, please contact us.`],
      },
      seller: {
        awaiting_payment: ["Your lot is reserved", "#1d4ed8", `A pharmacy reserved ${lot}. Please keep it aside and wait for payment confirmation.`],
        paid: ["New order: prepare for pick-up", "#059669", `The buyer has paid for ${lot}. A delivery courier will soon be on the way for pick-up. Please prepare the order.`],
        delivering: ["Your goods are on the way 🚚", "#0ea5e9", `${lot} is on its way to the buyer.`],
        received: ["Delivered: your payment is due", "#059669", `Delivery of ${lot} is confirmed. We will pay ${amt} into your registered account.`],
        released: ["You have been paid ✅", "#059669", `We have sent ${amt} for ${lot} to your registered account.`],
        cancelled: ["Reservation cancelled", "#b45309", `The order for ${lot} was cancelled.`],
      },
      owner: {
        awaiting_payment: ["Marketplace: new reservation", "#1d4ed8", `A pharmacy reserved ${lot} (${amt}).`],
        notreceived: ["Marketplace: payment marked not received", "#b45309", `The buyer was asked to check the payment for ${lot}.`],
        delivering: ["Marketplace: out for delivery", "#0ea5e9", `${lot} is out for delivery. The buyer has the delivery code.`],
        released: ["Marketplace: seller paid", "#059669", `${amt} for ${lot} is marked as paid to the seller.`],
        cancelled: ["Marketplace: order cancelled", "#b45309", `The order for ${lot} was cancelled.`],
        payment_sent: ["Marketplace payment submitted: confirm it", "#1d4ed8", `A pharmacy says it paid ${amt} for ${lot}. Check your bank and confirm.`],
        paid: ["Marketplace PAID: start processing", "#059669", `Payment of ${amt} for ${lot} is confirmed. Arrange delivery.`],
        received: ["Delivered: pay the seller", "#059669", `Delivery of ${lot} is confirmed. Pay ${amt} to the seller, then mark it as paid.`],
      },
    };
    const t = all[o.role]?.[st];
    if (!t) return new Response("No message for this status", { status: 200 });
    const email = String(o.email || "").trim();
    if (o.role !== "owner" && !email) return new Response("No email", { status: 200 });
    if (o.role === "seller" && o.reply) t[2] += replyButtons(site, o.reply);
    if (o.role === "owner" && st === "paid") {
      const [s] = await db(`sd_orders?select=seller_info&code=eq.${encodeURIComponent(o.code)}`);
      if (s) t[2] += box(esc(s.seller_info));
    }
    const body = layout(t[1], t[0], o.role === "owner" ? "Admin" : esc(o.name || "there"), t[2], o.code, site, "Open RareMed Supply",
      esc(Deno.env.get("SUPPORT_PHONE") || "+234 706 848 7037"));
    return await send(`${t[0]} · ${o.code}`, body, o.role === "owner" ? to : [email]);
  }

  // ₦500 "Talk to a pharmacist" consultation payments
  if (o.kind === "call") {
    const amt = naira(o.pay_amount || 500);
    const subj = paid
      ? `✅ ${amt} consultation PAID · call ${o.name}`
      : `💬 Consultation payment submitted · confirm ${amt} · ${o.name}`;
    const head = paid
      ? "Consultation payment confirmed. A pharmacist can call this patient now."
      : "A patient says they paid for a pharmacist call. Check your bank and confirm.";
    const callHtml = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#0f1f3d">
      <div style="background:${paid ? "#059669" : "#1d4ed8"};color:#fff;padding:18px 20px;border-radius:14px 14px 0 0">
        <div style="font-size:13px;opacity:.9">RareMed Supply · Talk to a pharmacist</div>
        <div style="font-size:20px;font-weight:700;margin-top:4px">${esc(head)}</div></div>
      <div style="border:1px solid #e2e8f0;border-top:none;border-radius:0 0 14px 14px;padding:18px 20px">
        <p style="font-size:26px;font-weight:800;margin:0">${amt}</p>
        <table style="width:100%;font-size:14px;line-height:1.7;margin-top:10px">
          <tr><td style="color:#64748b;width:110px">Patient</td><td><b>${esc(o.name)}</b></td></tr>
          <tr><td style="color:#64748b">Phone</td><td><a href="tel:${esc(o.phone)}">${esc(o.phone)}</a></td></tr>
          <tr><td style="color:#64748b">Call type</td><td>${esc(o.call_type)}</td></tr>
          ${o.pharmacist_name ? `<tr><td style="color:#64748b">Pharmacist</td><td><b>${esc(o.pharmacist_name)}</b></td></tr>` : ""}
          <tr><td style="color:#64748b">Payer name</td><td>${esc(o.payer_name)}</td></tr>
          <tr><td style="color:#64748b">Reference</td><td>${esc(o.pay_reference)}</td></tr>
          <tr><td style="color:#64748b">Concern</td><td>${esc(o.topic)}</td></tr>
        </table>
        <a href="${site}/staff" style="display:inline-block;margin-top:14px;background:#0f1f3d;color:#fff;text-decoration:none;padding:13px 22px;border-radius:10px;font-weight:700">Open staff portal</a>
      </div></div>`;
    return await send(subj, callHtml);
  }

  const subject = paid
    ? `✅ PAID · start processing ${o.code} · ${naira(o.total)}`
    : `💰 Payment submitted · confirm ${o.code} · ${naira(o.total)}`;
  const headline = paid
    ? "Payment confirmed. Start processing this order now."
    : "A patient says they have paid. Check your bank and confirm the payment.";
  const items = Array.isArray(o.items) ? o.items : [];
  const link = `${site}/staff`;

  const supplier = paid ? await suppliers(items) : "";

  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#0f1f3d">
    <div style="background:${paid ? "#059669" : "#1d4ed8"};color:#fff;padding:18px 20px;border-radius:14px 14px 0 0">
      <div style="font-size:13px;opacity:.9">RareMed Supply</div>
      <div style="font-size:20px;font-weight:700;margin-top:4px">${esc(headline)}</div>
    </div>
    <div style="border:1px solid #e2e8f0;border-top:none;border-radius:0 0 14px 14px;padding:18px 20px">
      <p style="font-size:26px;font-weight:800;margin:0">${naira(o.total)}</p>
      <p style="margin:4px 0 14px;color:#64748b">Order <b>${esc(o.code)}</b>${o.payer_name ? " · Payer: <b>" + esc(o.payer_name) + "</b>" : ""}</p>
      <table style="width:100%;font-size:14px;line-height:1.7">
        <tr><td style="color:#64748b;width:90px">Customer</td><td><b>${esc(o.customer_name)}</b></td></tr>
        <tr><td style="color:#64748b">Phone</td><td><a href="tel:${esc(o.phone)}">${esc(o.phone)}</a></td></tr>
        <tr><td style="color:#64748b">Deliver to</td><td>${esc(o.address)}, ${esc(o.city)}, ${esc(o.state)}${o.landmark ? " (" + esc(o.landmark) + ")" : ""}</td></tr>
        ${o.notes ? `<tr><td style="color:#64748b">Notes</td><td>${esc(o.notes)}</td></tr>` : ""}
      </table>
      ${items.length ? `<div style="background:#f8fafc;border:1px dashed #e2e8f0;border-radius:10px;padding:12px;margin:14px 0;font-size:14px;line-height:1.8">
        ${items.map((c: any) => `${esc(c.qty)}× <b>${esc(c.name)}</b> ${esc(c.strength || "")}`).join("<br>")}
        <br><span style="color:#64748b">Delivery fee: ${naira(o.delivery_fee)}</span></div>` : ""}
      ${supplier}
      <a href="${link}" style="display:inline-block;background:#0f1f3d;color:#fff;text-decoration:none;padding:13px 22px;border-radius:10px;font-weight:700">Open staff portal</a>
    </div></div>`;

  return await send(subject, html);
});