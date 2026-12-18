import { createClient } from "@/lib/supabase/client";

export type Account = {
  id: string;
  bank: string;
  holder: string;
  number: string;
  enabled: boolean;
  has_qr: boolean;
  revision: number;
};
export type State =
  "pending" | "review" | "correction" | "paid" | "expired" | "cancelled";
export type Transfer = {
  order_id: string;
  order_number: string;
  amount: number;
  recipient: string;
  institution: string;
  account_no: string;
  sender: string;
  bank: string;
  last4: string;
  state: State;
  claimed_ref: string | null;
  verified_ref: string | null;
  proof: string | null;
  reason: string | null;
  revision: number;
  updated_at: string;
  reviewed_at: string | null;
  created_at: string;
};
export type Order = {
  order_id: string;
  order_number: string;
  amount: number;
  status: string;
  delivery_fee: number;
  payment_method: string;
  payment_status: string;
  server_time: string;
  items: { name: string; qty: number; variant: string | null; total: number }[];
  transfer: (Transfer & { expires_at: string; qr: string | null }) | null;
};
export type Summary = Pick<
  Order,
  "order_number" | "status" | "payment_method" | "payment_status"
> & {
  id: string;
  total: number;
  created_at: string;
  state: State | null;
};
type API = {
  access: { ceo: boolean; reviewer: boolean; customer: boolean };
  accounts: Account[];
  save: { id: string };
  toggle: { id: string };
  queue: Transfer[];
  status: Order;
  orders: Summary[];
  approve: "paid";
  return: "correction";
  submit: "review" | "expired";
  cancel: "cancelled" | "expired";
};
export const bucket = "uol-transfer-proofs";
export const labels: Record<State, string> = {
  pending: "Awaiting transfer",
  review: "Under review",
  correction: "Check details",
  paid: "Payment verified",
  expired: "Time expired",
  cancelled: "Cancelled",
};
export const money = (value: number) =>
  "Rs. " +
  new Intl.NumberFormat("en-PK", { maximumFractionDigits: 2 }).format(value);
export const dateLabel = (value: string) =>
  new Date(value).toLocaleString("en-PK", {
    timeZone: "Asia/Karachi",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
export function message(e: unknown) {
  return e instanceof Error ? e.message : "Something went wrong. Please retry.";
}
export async function payment<K extends keyof API>(
  op: K,
  body: Record<string, unknown> = {},
): Promise<API[K]> {
  const { data, error } = await createClient().rpc("uol_payment", { op, body });
  if (error) {
    if (error.code === "23505")
      throw new Error("This account is already registered.");
    if (error.code === "P0001") throw new Error(error.message);
    if (error.code === "42501")
      throw new Error("Please sign in with an authorized account.");
    throw new Error(
      "Unable to load payment details. Check your connection and try again.",
    );
  }
  return data;
}
export const cartKey = "umeed-marketplace-cart";
export type Line = { productId: string; quantity: number; variant?: string };
export type Product = {
  id: string;
  name: string;
  price: number;
  image_url: string | null;
  stock_quantity: number;
  vendor_id: string;
  vendor_name: string;
  delivery_methods: string[];
  options: {
    id: string;
    name: string;
    stock: number;
    price: number;
    image: string | null;
  }[];
};
export type Catalogue = {
  products: Product[];
  standard: number;
  express: number | null;
};
export function readCart(): Line[] {
  const lines = JSON.parse(localStorage.getItem(cartKey) || "[]");
  if (!Array.isArray(lines)) throw new Error("The saved cart cannot be read.");
  return lines.filter(
    (item) =>
      item &&
      typeof item.productId === "string" &&
      Number.isInteger(item.quantity) &&
      item.quantity > 0,
  );
}
export async function catalogue(lines?: Line[]): Promise<Catalogue> {
  const search = lines?.length
    ? "?ids=" + encodeURIComponent(lines.map((l) => l.productId).join(","))
    : "";
  const response = await fetch("/api/marketplace/catalogue" + search, {
    cache: "no-store",
  });
  if (!response.ok)
    throw new Error("We couldn’t load the catalogue. Refresh and try again.");
  return response.json();
}

// Re-encode local uploads to remove image metadata and avoid serving arbitrary files.
async function imageCanvas(file: File, limit: number) {
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 10 * 1024 * 1024
  )
    throw new Error("Use a PNG, JPG or WebP image up to 10 MB.");
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("Please choose a readable image.");
  });
  const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("Your browser could not prepare the image.");
  }
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}
export async function merchantQr(file: File) {
  const data = (await imageCanvas(file, 680)).toDataURL("image/png");
  if (data.length > 750000)
    throw new Error("Crop the image to just the QR code and try again.");
  return data;
}
export async function uploadReceipt(file: File, order: string) {
  const db = createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) throw new Error("Sign in again to submit your proof.");
  const canvas = await imageCanvas(file, 1920);
  const jpeg = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.88),
  );
  if (!jpeg || jpeg.size > 5242880)
    throw new Error("Crop your screenshot or use the transaction ID.");
  const path = `${user.id}/${order}/${crypto.randomUUID()}.jpg`;
  const { error } = await db.storage.from(bucket).upload(path, jpeg, {
    contentType: "image/jpeg",
    cacheControl: "0",
    upsert: false,
  });
  if (error)
    throw new Error(
      "The screenshot could not be saved. Retry or use the transaction ID.",
    );
  return path;
}
