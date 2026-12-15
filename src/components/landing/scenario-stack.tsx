"use client";

import { useState } from "react";
import { BookOpen, FileText, Quote, Sigma } from "lucide-react";
import { CapsuleTrigger, ModalCardOverlay } from "@/components/react-bits/modal-cards";
import { featureCardData, featureDetails } from "./feature-details";
import { SmartUiSection } from "./smart-ui-section";
import layout from "./landing-frame.module.css";
import styles from "./scenario-stack.module.css";

const features = ["learning", "research", "conversion"] as const;
type Scenario = typeof features[number];

function Specimen({ feature }: { feature: Scenario }) {
  if (feature === "learning") {
    return <div className={styles.evidence}>
      <span>数字逻辑 · 错题本</span>
      <strong>卡诺图化简：<br/>四变量含无关项</strong><small>待复习 · 错题本共 3 题</small>
    </div>;
  }
  if (feature === "research") {
    return <div className={styles.evidence}><Quote size={22}/><span>研究问题</span>
      <strong>编译器为什么普遍<br/>采用 SSA 中间表示？</strong><small>证据 · 公开论文与技术文档</small>
    </div>;
  }
  return <div className={styles.paper}><span><FileText size={15}/>离散数学讲义.pdf</span>
    <strong>谓词逻辑与量词</strong><div><Sigma size={16}/> ∀x (P(x) → Q(x))</div>
    <small>全称量词 · 蕴含式</small></div>;
}

export function ScenarioStack({ signedIn }: { signedIn: boolean }) {
  const [open, setOpen] = useState<Scenario | null>(null);
  return (
    <section data-home-section="scroll" id="learning-how-to" className={`${layout.frame} ${styles.section}`}>
      <header className={styles.header}>
        <h2>读资料、做研究、交成果</h2>
        <a href="#smart-ui" className="inline-flex items-center gap-2 text-sm text-[var(--color-text-primary)] hover:underline"><BookOpen size={15}/>体验交互图示</a>
      </header>
      <div className={styles.grid}>
        <SmartUiSection />
        {features.map(feature => {
          const detail = featureDetails[feature];
          return (
            <article key={feature} className={`${styles.card} ${styles[feature]}`}>
              <div className={styles.specimen}><Specimen feature={feature}/></div>
              <div className={styles.copy}>
                <h3>{detail.title}</h3>
                <p>{detail.tagline}</p>
                <CapsuleTrigger label={detail.title + "详情"} onClick={() => setOpen(feature)}/>
              </div>
            </article>
          );
        })}
      </div>
      <ModalCardOverlay card={open ? featureCardData(open, signedIn) : null} onClose={() => setOpen(null)} ariaLabel="功能详情"/>
    </section>
  );
}
