import { sleep } from "./util";
import { globalFetch } from "./globalApi.svelte";

const BGM_RETRY_DELAY = 5000

let bgmElement:HTMLAudioElement|null = null;
//Sources that failed to play and are waiting to be tried again
const failedBgm = new Set<string>()

function playBgm(src:string, volume:number){
    //The source is empty when its asset could not be loaded
    if(!src || failedBgm.has(src)){
        return
    }

    const audio = new Audio(src)
    //Setting a volume outside 0 to 1 throws, which would stop the polling loop
    audio.volume = Number.isNaN(volume) ? 0.5 : Math.min(Math.max(volume, 0), 1)
    bgmElement = audio

    //A failed bgm never fires 'ended', so release it here to let other bgm play
    const onFail = ()=>{
        if(bgmElement !== audio){
            return
        }
        bgmElement = null
        failedBgm.add(src)
        setTimeout(()=>failedBgm.delete(src), BGM_RETRY_DELAY)
    }

    audio.addEventListener('ended', ()=>{
        if(bgmElement === audio){
            bgmElement = null
        }
    })
    audio.addEventListener('error', onFail)
    audio.play().catch(onFail)
}

function dismissCodeBlockMenu() {
    document.getElementById('code-contextmenu')?.remove()
}

function showCodeBlockMenu(e:MouseEvent){
    const node = e.target instanceof Element ? e.target.closest('[x-hl-lang]') : null
    const hlLang = node?.getAttribute('x-hl-lang')
    if(!hlLang){
        return
    }

    e.preventDefault()

    const prevContextMenu = document.getElementById('code-contextmenu')
    if (prevContextMenu) {
        prevContextMenu.remove()
    } else {
        // Replacements share this listener until the next click. It looks up the current menu.
        document.addEventListener('click', dismissCodeBlockMenu, { once: true })
    }

    const menu = document.createElement('div')
    menu.id = 'code-contextmenu'
    menu.setAttribute('class', 'fixed z-50 min-w-[160px] py-2 bg-gray-800 rounded-lg border border-gray-700')

    const copyOption = document.createElement('div')
    copyOption.textContent = 'Copy'
    copyOption.setAttribute('class', 'px-4 py-2 text-sm text-gray-300 hover:bg-gray-700 cursor-pointer')
    copyOption.addEventListener('click', ()=>{
        navigator.clipboard.writeText(node.textContent)
        menu.remove()
    })

    const downloadOption = document.createElement('div');
    downloadOption.textContent = 'Download';
    downloadOption.setAttribute('class', 'px-4 py-2 text-sm text-gray-300 hover:bg-gray-700 cursor-pointer')
    downloadOption.addEventListener('click', ()=>{
        const a = document.createElement('a')
        a.href = URL.createObjectURL(new Blob([node.textContent], {type: 'text/plain'}))
        a.download = 'code.' + hlLang
        a.click()
        menu.remove()
    })

    menu.appendChild(copyOption)
    menu.appendChild(downloadOption)

    menu.style.left = e.clientX + 'px'
    menu.style.top = e.clientY + 'px'

    document.body.appendChild(menu)
}

function runControlNode(node:Element){
    const ctrlName = node.getAttribute('risu-ctrl');

    if(ctrlName){
        const split = ctrlName.split('___');

        switch(split[0]){
            case 'bgm':{
                const volume = split[1] === 'auto' ? 0.5 : parseFloat(split[1]);
                if(!bgmElement){
                    playBgm(split[2], volume)
                }
                break
            }
        }
    }
}

export async function startObserveDom(){
    //One delegated listener covers every code block, including ones rendered later
    document.addEventListener('contextmenu', showCodeBlockMenu)

    //Polling restarts the bgm after it ends, as long as its element is still in the page
    while(true){
        document.querySelectorAll('[risu-ctrl]').forEach(runControlNode);
        await sleep(100);
    }
}


let claudeObserverRunning = false;
let lastClaudeObserverLoad = 0;
let lastClaudeRequestTimes = 0;
let lastClaudeObserverPayload:any = null;
let lastClaudeObserverHeaders:any = null;
let lastClaudeObserverURL:any = null;

export function registerClaudeObserver(arg:{
    url:string,
    body:any,
    headers:any,
}) {
    lastClaudeRequestTimes = 0;
    lastClaudeObserverLoad = Date.now();
    lastClaudeObserverPayload = safeStructuredClone(arg.body)
    lastClaudeObserverHeaders = arg.headers;
    lastClaudeObserverURL = arg.url;
    lastClaudeObserverPayload.max_tokens = 10;
    claudeObserver()
}

function claudeObserver(){
    if(claudeObserverRunning){
        return
    }
    claudeObserverRunning = true;

    const fetchIt = async (tries = 0)=>{
        const res = await globalFetch(lastClaudeObserverURL, {
            body: lastClaudeObserverPayload,
            headers: lastClaudeObserverHeaders,
            method: "POST"
        })
        if(res.status >= 400){
            if(tries < 3){
                fetchIt(tries + 1)
            }
        }
    }

    const func = ()=>{       
        //request every 4 minutes and 30 seconds
        if(lastClaudeObserverLoad > Date.now() - 1000 * 60 * 4.5){
            return
        }
        
        if(lastClaudeRequestTimes > 4){
            return
        }
        fetchIt()
        lastClaudeObserverLoad = Date.now();
        lastClaudeRequestTimes += 1;
    }
    
    setInterval(func, 20000)
}