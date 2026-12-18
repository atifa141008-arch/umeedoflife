import { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";

// In-memory database. No customer records, live credentials or network required.
const fixture = `
create role authenticated;
create role anon;
create schema auth;
create table auth.users(id uuid primary key, role text);
create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
create function public.my_role() returns text language sql as $$select role from auth.users where id=auth.uid()$$;
create function public.has_perm(text) returns boolean language sql as $$select public.my_role() in ('finance_manager','ceo')$$;
create table public.audit_logs(actor uuid,action text,entity text,details jsonb);
create table public.orders(id uuid primary key default gen_random_uuid(),order_number text default 'UM-TEST',buyer_id uuid,
 status text default 'placed',payment_method text default 'cod',payment_status text default 'pending',total numeric default 350,
 created_at timestamptz default now(),delivery_fee numeric default 250,checkout_key uuid);
create table public.vendor_orders(order_id uuid references orders,confirmed_at timestamptz,status text default 'new',cod_received_at timestamptz);
create table public.order_items(order_id uuid, product_name text,quantity integer,variant_name text,line_total numeric);
create function public.place_order(items jsonb,ship jsonb) returns uuid language plpgsql set search_path=public,pg_temp as $$
declare oid uuid;
begin
 select id into oid from orders where buyer_id=auth.uid() and checkout_key=(ship->>'request_id')::uuid;
 if found then return oid; end if;
 insert into orders(buyer_id,checkout_key) values(auth.uid(),(ship->>'request_id')::uuid) returning id into oid;
 insert into vendor_orders(order_id) values(oid);
 insert into order_items values(oid,'Test',1,null,100);
 return oid;
end $$;
create schema storage;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(name text primary key,bucket_id text,owner_id text);
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated;
grant insert,select on storage.objects to authenticated;`;

test("wallet and bank transfers are bound to the buyer, receipt, order and reviewer", async (ctx) => {
  const db = new PGlite();
  ctx.after(() => db.close());
  await db.exec(fixture);
  const migration = await readFile(
    new URL(
      "../supabase/migrations/20261218183843_marketplace_manual_payments.sql",
      import.meta.url,
    ),
    "utf8",
  );
  await db.exec(migration);
  const [ceo, finance, buyer, other, staff] = Array.from({ length: 5 }, () =>
    randomUUID(),
  );
  for (const [id, role] of [
    [ceo, "ceo"],
    [finance, "finance_manager"],
    [buyer, "customer"],
    [other, "customer"],
    [staff, "co_ceo"],
  ])
    await db.query("insert into auth.users values($1,$2)", [id, role]);
  const as = async (id) => {
    await db.exec("reset role");
    await db.query("select set_config('test.uid',$1,false)", [id ?? ""]);
    await db.exec(id ? "set role authenticated" : "set role anon");
  };
  const call = async (op, body = {}) =>
    (
      await db.query("select public.uol_payment($1,$2::jsonb) val", [
        op,
        JSON.stringify(body),
      ])
    ).rows[0].val;
  const bucket = "uol-transfer-proofs";
  const upload = (path, uid) =>
    db.query("insert into storage.objects values($1,$2,$3)", [
      path,
      bucket,
      uid,
    ]);
  const proofs = async () =>
    (await db.query("select * from storage.objects")).rows.length;
  const merchant = {
    bank: "JazzCash",
    holder: "UOL Test",
    number: "03000000123",
    enabled: true,
  };
  await as(null);
  await assert.rejects(call("accounts"), /permission denied/);
  await as(finance);
  await assert.rejects(call("save", merchant), /Only the CEO/);
  await as(staff);
  await assert.rejects(call("queue"), /Review access/);
  await as(ceo);
  const { id: account } = await call("save", merchant);
  const sender = { holder: "Test Buyer", bank: "Example Bank", last4: "4567" };
  const order = {
    account,
    account_revision: 1,
    key: randomUUID(),
    ship: {},
    items: [{ id: randomUUID(), qty: 1 }],
    ...sender,
    total: 350,
  };
  await as(buyer);
  assert.equal((await call("accounts"))[0].number, "0123");
  await assert.rejects(
    db.query("select * from uol_pay.accounts"),
    /permission denied/,
  );
  await assert.rejects(
    call("checkout", { ...order, total: 1 }),
    /Prices changed/,
  );
  const id = await call("checkout", order);
  assert.equal(await call("checkout", order), id);
  const receipt = `${buyer}/${id}/${randomUUID()}.jpg`;
  const submit = { id, revision: 1, ...sender, proof: receipt };
  await assert.rejects(call("submit", submit), /upload/);
  await as(other);
  await assert.rejects(call("status", { id }), /unavailable/);
  await assert.rejects(upload(receipt, other), /row-level/);
  await as(buyer);
  await upload(receipt, buyer);
  await assert.rejects(call("submit", { ...submit, proof: "" }), /screenshot/);
  assert.equal(await call("submit", submit), "review");
  await assert.rejects(call("approve", submit), /Access denied/);
  await as(other);
  assert.equal(await proofs(), 0);
  await as(finance);
  assert.equal(await proofs(), 1);
  assert.equal((await call("queue")).length, 1);
  const approval = {
    id,
    revision: 2,
    checked: true,
    amount: 350,
    receiver: "0123",
    ...sender,
    reference: "TEST1234",
  };
  for (const mismatch of [
    { checked: false },
    { amount: 12 },
    { last4: "4321" },
    { bank: "Other" },
    { holder: "Wrong" },
    { receiver: "1234" },
    { reference: "" },
  ])
    await assert.rejects(
      call("approve", { ...approval, ...mismatch }),
      /do not match/,
    );
  assert.equal(
    await call("return", { id, revision: 2, reason: "Correct the ID" }),
    "correction",
  );
  await as(buyer);
  await assert.rejects(call("submit", submit), /Refresh/);
  await call("submit", {
    ...submit,
    revision: 3,
    proof: "",
    reference: "test1234",
  });
  await as(ceo);
  await assert.rejects(
    call("approve", { ...approval, revision: 4, reference: "TEST4321" }),
    /do not match/,
  );
  assert.equal(await call("approve", { ...approval, revision: 4 }), "paid");
  await assert.rejects(
    call("approve", { ...approval, revision: 4 }),
    /Refresh/,
  );
  await as(buyer);
  assert.equal((await call("status", { id })).payment_status, "paid");
  const next = await call("checkout", { ...order, key: randomUUID() });
  await assert.rejects(call("submit", { ...submit, id: next }), /upload/);
  await call("submit", {
    ...submit,
    id: next,
    proof: "",
    reference: "TEST1234",
  });
  await as(finance);
  await assert.rejects(
    call("approve", { ...approval, id: next }),
    /already used/,
  );
  await as(buyer);
  const cancel = await call("checkout", { ...order, key: randomUUID() });
  await call("cancel", { id: cancel, revision: 1 });
  assert.equal((await call("status", { id: cancel })).status, "cancelled");
  const expire = await call("checkout", { ...order, key: randomUUID() });
  await as(ceo);
  await call("toggle", { id: account, revision: 1 });
  await as(buyer);
  assert.equal((await call("accounts")).length, 0);
  await assert.rejects(
    call("checkout", { ...order, key: randomUUID() }),
    /Receiving account changed/,
  );
  const cod = await call("cod", order);
  assert.equal((await call("status", { id: cod })).transfer, null);
  await db.exec("reset role");
  await assert.rejects(
    db.query("update vendor_orders set status='confirmed' where order_id=$1", [
      expire,
    ]),
    /verified first/,
  );
  await assert.rejects(
    db.query(
      "update vendor_orders set cod_received_at=now() where order_id=$1",
      [id],
    ),
    /prepaid/,
  );
  await db.exec(
    "update uol_pay.transfers set expires_at=now()-interval '1 minute';select uol_pay.expire_holds()",
  );
  assert.equal(
    (await call("status", { id: expire })).transfer.state,
    "expired",
  );
  assert.equal((await call("status", { id: next })).transfer.state, "review");
  assert.equal(
    (
      await db.query("select count(*) from uol_pay.history where order_id=$1", [
        id,
      ])
    ).rows[0].count,
    5,
  );
});
