import {useId} from "react";
import {FiGlobe} from "@react-icons/all-files/fi/FiGlobe";
import {FiLock} from "@react-icons/all-files/fi/FiLock";
import {FiLink} from "@react-icons/all-files/fi/FiLink";
import {FiLink2} from "@react-icons/all-files/fi/FiLink2";
import {FiX} from "@react-icons/all-files/fi/FiX";
import ShareLink from "./ShareLink";
import share from "./sharing.module.css";
import Dropdown from "react-bootstrap/Dropdown";
import Modal from "react-bootstrap/Modal";
import {FiPlus} from "@react-icons/all-files/fi/FiPlus";
import navigation from "./AuthoringNavigation.module.css";

const tools = [
  ["inspector","Card preview"], ["script","Card code"], ["spreadsheet","Spreadsheet"],
  ["play_webgl","Playtest"], ["tests_revisions","Tests & history"],
] as const;

export function ChatTools({onChoose}: {onChoose: (tool: typeof tools[number][0]) => void}) {
  return <Dropdown drop="up">
    <Dropdown.Toggle variant="link" className={navigation.iconButton} aria-label="Open authoring tools" title="Tools"><FiPlus /></Dropdown.Toggle>
    <Dropdown.Menu variant="dark" className={navigation.menu}>
      {tools.map(([id,label])=><Dropdown.Item as="button" key={id} onClick={()=>onChoose(id)}>{label}</Dropdown.Item>)}
    </Dropdown.Menu>
  </Dropdown>;
}

export function ShareProjectDialog({open, onClose, name, sharedUrl, status, disabled, copied, onCopy, onToggle}: {
  open:boolean; onClose:()=>void; name:string; sharedUrl?:string; status?:string | null;
  disabled:boolean; copied:boolean; onCopy:()=>void; onToggle:()=>void;
}) {
  const titleId = useId();
  return <Modal show={open} onHide={onClose} centered dialogClassName={share.dialog} contentClassName={share.content} aria-labelledby={titleId}>
    <div className={share.header}><h2 id={titleId}>Share {name}</h2>
      <button className={share.close} aria-label="Close sharing" title="Close" onClick={onClose}><FiX aria-hidden="true"/></button>
    </div>
    <div className={share.access}>
      {sharedUrl ? <FiGlobe aria-hidden="true"/> : <FiLock aria-hidden="true"/>}
      <div><strong>{sharedUrl ? "Anyone with the link" : "Private project"}</strong>
        <p>{sharedUrl ? "People can preview and play the selected card, and fork the project’s source." : "Create a link so others can preview and play the selected card, and fork the project’s source."}</p>
      </div>
    </div>
    {sharedUrl && <ShareLink url={sharedUrl} label="Shared card link" copied={copied} onCopy={onCopy}/>}
    {status && <output>{status}</output>}
    <div className={share.footer}>
      <button className={sharedUrl ? share.secondary : share.primary} disabled={disabled} onClick={onToggle}>
        {sharedUrl ? <FiLink2 aria-hidden="true"/> : <FiLink aria-hidden="true"/>}{sharedUrl ? "Stop sharing" : "Create share link"}
      </button>
    </div>
  </Modal>;
}
