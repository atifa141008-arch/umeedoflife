import { connection, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export async function GET(request: Request) {
  await connection();
  const db = await createClient();
  const ids = new URL(request.url).searchParams
    .get("ids")
    ?.split(",")
    .filter(Boolean);
  if (
    ids &&
    (ids.length > 100 || ids.some((id) => !/^[0-9a-f-]{36}$/i.test(id)))
  ) {
    return NextResponse.json(
      { error: "Check the cart items." },
      { status: 400 },
    );
  }
  let query = db
    .from("products")
    .select(
      "id,name,slug,description,price,sale_price,image_urls,vendor_id,category_id,created_at,stock,is_featured,sold_count,delivery_methods",
    )
    .eq("status", "approved")
    .eq("listing_type", "regular")
    .order("created_at", { ascending: false });
  if (ids?.length) query = query.in("id", ids);
  const [list, categories, fees] = await Promise.all([
    query.limit(100),
    db
      .from("categories")
      .select("id,name,slug,description,sort_order")
      .eq("active", true)
      .order("sort_order"),
    db
      .from("platform_settings")
      .select("key,value")
      .in("key", [
        "delivery_fee_per_vendor",
        "express_delivery_fee_per_vendor",
      ]),
  ]);
  const rows = list.data ?? [];
  const [vendors, variants] = await Promise.all([
    rows.length
      ? db
          .from("vendors")
          .select("id,store_name,slug,logo_url")
          .eq("status", "active")
          .in("id", [...new Set(rows.map((p) => p.vendor_id))])
      : { data: [], error: null },
    rows.length
      ? db
          .from("product_variants")
          .select("id,product_id,name,price,sale_price,stock,image_url")
          .in(
            "product_id",
            rows.map((p) => p.id),
          )
          .order("position")
      : { data: [], error: null },
  ]);
  if (list.error || vendors.error || variants.error || fees.error) {
    return NextResponse.json(
      { error: "We couldn’t load products. Please try again." },
      { status: 503 },
    );
  }
  const stores = vendors.data.map((v) => ({
    id: v.id,
    name: v.store_name,
    slug: v.slug,
    logo_url: v.logo_url,
    is_verified: true,
  }));
  const products = rows.flatMap((p) => {
    const vendor = stores.find((s) => s.id === p.vendor_id);
    if (!vendor) return [];
    const options = variants.data
      .filter((v) => v.product_id === p.id)
      .map((v) => ({
        id: v.id,
        name: v.name,
        stock: v.stock,
        price: Number(v.sale_price ?? v.price),
        image: v.image_url,
      }));
    const available = options.filter((v) => v.stock > 0);
    const price = options.length
      ? Math.min(
          ...(available.length ? available : options).map((v) => v.price),
        )
      : Math.min(Number(p.sale_price ?? p.price), Number(p.price));
    return [
      {
        id: p.id,
        name: p.name,
        slug: p.slug,
        description: p.description,
        price,
        compare_at_price:
          !options.length && price < p.price ? Number(p.price) : null,
        image_url: p.image_urls?.[0] ?? null,
        hover_image_url: p.image_urls?.[1] ?? null,
        vendor_id: p.vendor_id,
        vendor_name: vendor.name,
        vendor_verified: true,
        stock_quantity: options.length && !available.length ? 0 : p.stock,
        created_at: p.created_at,
        is_featured: p.is_featured,
        is_best_seller: p.sold_count > 0,
        is_new_arrival: true,
        category:
          categories.data?.find((c) => c.id === p.category_id)?.name ?? null,
        delivery_methods: p.delivery_methods,
        options,
      },
    ];
  });
  const fee = (key: string) => fees.data.find((row) => row.key === key)?.value;
  return NextResponse.json(
    {
      products,
      stores,
      categories: categories.data ?? [],
      banners: [],
      standard: Number(fee("delivery_fee_per_vendor") ?? 0),
      express:
        fee("express_delivery_fee_per_vendor") == null
          ? null
          : Number(fee("express_delivery_fee_per_vendor")),
      meta: {
        productCount: products.length,
        categoryCount: categories.data?.length ?? 0,
        bannerCount: 0,
        storeCount: stores.length,
      },
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
