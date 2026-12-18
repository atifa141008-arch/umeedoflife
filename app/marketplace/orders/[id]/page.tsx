import OrderDetails from "@/components/payments/OrderDetails";
export const instant = false;
export default async function OrderPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <OrderDetails key={id} id={id} />;
}
