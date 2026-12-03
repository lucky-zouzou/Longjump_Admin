import type {ReactNode} from 'react';

/** Secondary guidance is available beside the work without competing with it.
 * Keep validation errors, current data gaps and release gates outside this disclosure.
 */
export default function ContextHelp({title='说明',children}:{title?:string;children:ReactNode}){
 return <details className="context-help"><summary>{title}</summary><div className="context-help-body">{children}</div></details>;
}
