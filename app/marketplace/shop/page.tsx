"use client";
import Image from "next/image";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Page, ErrorNote, Loading } from "@/components/payments/Common";
import {
  catalogue,
  readCart,
  cartKey,
  message,
  money,
  type Product,
} from "@/components/payments/api";

export default function Shop() {
  const [items, setItems] = useState<Product[] | null>(null);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    catalogue()
      .then((data) => {
        setItems(data.products);
        setQuery(new URLSearchParams(location.search).get("search") || "");
      })
      .catch((e) => setError(message(e)));
  }, []);
  const results = items?.filter((p) =>
    (p.name + " " + p.vendor_name)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  function add(p: Product) {
    try {
      const rows = readCart();
      const line = rows.find((row) => row.productId === p.id);
      if (line && line.quantity >= Math.min(50, p.stock_quantity))
        return setNotice(
          "You already have the available quantity in your cart.",
        );
      if (line) line.quantity++;
      else rows.push({ productId: p.id, quantity: 1 });
      localStorage.setItem(cartKey, JSON.stringify(rows));
      setNotice(p.name + " added to cart");
    } catch (e) {
      setError(message(e));
    }
  }
  return (
    <Page title="Shop" back="/marketplace" label="Marketplace">
      <div className="up-row">
        <input
          type="search"
          aria-label="Search products"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search products and stores"
        />
        <Link className="up-btn" href="/marketplace/cart">
          View cart →
        </Link>
      </div>
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="up-hint">
          {notice} · <Link href="/marketplace/cart">Go to cart</Link>
        </p>
      )}
      {!items && !error && <Loading />}
      {results?.length === 0 && <p>No matching items found.</p>}
      <div className="up-products">
        {results?.map((p) => (
          <article key={p.id} className="up-card">
            {p.image_url && (
              <Image
                unoptimized
                width={400}
                height={400}
                className="up-product"
                alt={p.name}
                src={p.image_url}
              />
            )}
            <small>{p.vendor_name}</small>
            <h2>{p.name}</h2>
            <strong>
              {p.options.length ? "From " : ""}
              {money(p.price)}
            </strong>
            <button
              className="up-btn"
              disabled={p.stock_quantity < 1}
              onClick={() => add(p)}
            >
              {p.stock_quantity ? "Add to cart" : "Out of stock"}
            </button>
          </article>
        ))}
      </div>
    </Page>
  );
}
