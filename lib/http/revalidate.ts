import { revalidatePath } from "next/cache";

/** Every page that shows ledger entries or uploads. Call it after an import is saved, corrected, undone or deleted. */
export function revalidateImportPages(): void {
  revalidatePath("/dashboard");
  revalidatePath("/monthly");
  revalidatePath("/imports");
  revalidatePath("/portfolio");
  revalidatePath("/analytics");
}
