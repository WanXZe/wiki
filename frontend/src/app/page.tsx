import { redirect } from "next/navigation";
import { MODULES } from "@/generated/modules";

export default function HomePage() {
  redirect(MODULES[0]?.path || "/blog");
}
