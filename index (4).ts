// Supabase Edge Function: order-notify
// Emails the owner the moment a patient submits payment, and again when payment is confirmed.
// Secrets needed: RESEND_API_KEY, NOTIFY_EMAIL (comma-separated allowed), WEBHOOK_SECRET
// Optional: FROM_EMAIL (default "RareMed Orders <onboarding@resend.dev>"), SITE_URL

const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const naira = (n: unknown) => "₦" + Number(n || 0).toLocaleString("en-NG");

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
    const patientHtml = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#0f1f3d">
      <div style="background:${t.color};color:#fff;padding:22px;border-radius:14px 14px 0 0">
        <div style="font-size:13px;opacity:.9">RareMed Supply</div>
        <div style="font-size:22px;font-weight:700;margin-top:6px">${t.title}</div></div>
      <div style="border:1px solid #e2e8f0;border-top:none;border-radius:0 0 14px 14px;padding:22px;line-height:1.7;font-size:15px">
        <p style="margin:0 0 12px">Hello ${first},</p>
        <p style="margin:0 0 16px">${t.body}</p>
        <p style="margin:0 0 18px;color:#64748b">Order number: <b style="color:#0f1f3d">${esc(o.code)}</b></p>
        <a href="${trackLink}" style="display:inline-block;background:#1d4ed8;color:#fff;text-decoration:none;padding:13px 22px;border-radius:10px;font-weight:700">Track my order</a>
        <p style="margin:22px 0 0;font-size:13px;color:#64748b">Questions? WhatsApp or call us on ${esc(support)}.</p>
      </div></div>`;
    return await send(`${t.subj} · ${o.code}`, patientHtml, [email]);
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
      <a href="${link}" style="display:inline-block;background:#0f1f3d;color:#fff;text-decoration:none;padding:13px 22px;border-radius:10px;font-weight:700">Open staff portal</a>
    </div></div>`;

  return await send(subject, html);
});
