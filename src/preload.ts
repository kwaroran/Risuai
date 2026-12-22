import { isWeb } from "./ts/platform";
import { initLeaveGuard } from "./ts/leaveGuard";

export function preLoadCheck(){
    const searchParams = new URLSearchParams(location.search);

    // Check if the user has visited the main page
    if(!isWeb) {
        localStorage.setItem('mainpage', 'visited');
    }
    else if(searchParams.has('mainpage')) {
        localStorage.setItem('mainpage', searchParams.get('mainpage'));
    }

    // Always asks on the official web; elsewhere only when the confirmOnLeave option is on
    initLeaveGuard()

    return true;
}