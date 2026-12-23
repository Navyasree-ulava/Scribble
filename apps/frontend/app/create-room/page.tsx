import { redirect } from "next/navigation";

// Creating a board now lives on the dashboard, which also shows existing boards.
export default function CreateRoomPage() {
  redirect("/dashboard");
}
