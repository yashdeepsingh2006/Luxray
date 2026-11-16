"use client";

import { useState } from "react";
import { API_TARGETS, type ApiTarget } from "@/utils/luxrayConstants";

export function useApiInspection() {
  const [selectedTarget, setSelectedTarget] = useState<ApiTarget>(API_TARGETS[0]);
  const [captureFilter, setCaptureFilter] = useState("ALL_TRAFFIC");
  const [protocolFilter, setProtocolFilter] = useState("HTTP/2 + WS");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSuccessToast, setIsSuccessToast] = useState(false);
  const [toastMessage, setToastMessage] = useState("");

  const handleStartCapture = () => {
    setIsModalOpen(true);
  };

  const handleExportSpec = () => {
    setIsModalOpen(false);
    setToastMessage(`Exported OpenAPI 3.1 Spec for ${selectedTarget.name}`);
    setIsSuccessToast(true);
    setTimeout(() => {
      setIsSuccessToast(false);
    }, 4000);
  };

  return {
    selectedTarget,
    setSelectedTarget,
    captureFilter,
    setCaptureFilter,
    protocolFilter,
    setProtocolFilter,
    isModalOpen,
    setIsModalOpen,
    isSuccessToast,
    toastMessage,
    handleStartCapture,
    handleExportSpec,
  };
}
