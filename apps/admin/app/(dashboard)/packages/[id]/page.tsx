"use client";
import { useParams } from "next/navigation";
import PackageEditor from "../editor";

export default function EditPackagePage() {
  const { id } = useParams<{ id: string }>();
  return <PackageEditor key={id} id={id} />;
}
