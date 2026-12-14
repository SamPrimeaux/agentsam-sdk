import React from "react";
import { createRoot } from "react-dom/client";
import { WorkflowLab } from "./WorkflowLab";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Workflow Lab root element is missing.");
createRoot(root).render(
  <React.StrictMode>
    <WorkflowLab />
  </React.StrictMode>,
);
