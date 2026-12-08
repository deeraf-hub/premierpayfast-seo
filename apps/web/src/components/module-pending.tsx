"use client";

import { Construction } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/common";

/** Temporary page body for a module whose dashboard view is still being built. */
export function ModulePending({ title, description }: { title: string; description: string }) {
  return (
    <div>
      <PageHeader title={title} description={description} />
      <EmptyState icon={Construction} title="This view is being built" description="The API for this module is in place; its dashboard page is being added." />
    </div>
  );
}
