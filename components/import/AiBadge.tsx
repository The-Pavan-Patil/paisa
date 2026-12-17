import { Badge } from "@/components/ui/badge";

/** Marks what the model sorted and the owner has not changed. */
export function AiBadge() {
  return (
    <Badge className="px-1.5 py-0 text-[10px]">
      <span className="sr-only">Sorted by </span>AI
    </Badge>
  );
}
