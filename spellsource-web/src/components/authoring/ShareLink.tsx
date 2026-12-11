import {FiCheck} from "@react-icons/all-files/fi/FiCheck";
import {FiCopy} from "@react-icons/all-files/fi/FiCopy";
import {FiLink} from "@react-icons/all-files/fi/FiLink";
import styles from "./sharing.module.css";

export default function ShareLink({url, label, copied, onCopy}: {url:string; label:string; copied:boolean; onCopy:()=>void}) {
  return <div className={styles.linkField}>
    <FiLink aria-hidden="true"/>
    <input aria-label={label} readOnly value={url} onFocus={e=>e.target.select()}/>
    <button type="button" onClick={onCopy} title={copied ? "Copied" : "Copy link"} aria-label={copied ? "Copied" : "Copy link"}>
      {copied ? <FiCheck aria-hidden="true"/> : <FiCopy aria-hidden="true"/>}
    </button>
    <span className="visually-hidden" aria-live="polite">{copied && "Link copied"}</span>
  </div>;
}
