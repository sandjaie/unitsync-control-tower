"use client";

import { useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function OperationConfirm({
  title,
  description,
  label,
  disabled = false,
  destructive = false,
  onLaunch,
}: {
  title: string;
  description: string;
  label: string;
  disabled?: boolean;
  destructive?: boolean;
  onLaunch: (confirmation: string) => Promise<void>;
}) {
  const [value, setValue] = useState("");
  return (
    <AlertDialog onOpenChange={(open) => !open && setValue("")}>
      <AlertDialogTrigger asChild>
        <Button variant={destructive ? "destructive" : "default"} className="w-full" disabled={disabled}>{label}</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex flex-col gap-2">
          <label htmlFor={`confirm-${title}`} className="text-sm font-medium">Type <span className="font-mono">staging</span> to continue</label>
          <Input id={`confirm-${title}`} value={value} onChange={(event) => setValue(event.target.value)} autoComplete="off" />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={value !== "staging" || disabled} onClick={() => void onLaunch(value)}>
            Launch operation
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
