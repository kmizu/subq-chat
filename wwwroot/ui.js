const byId = id => document.getElementById(id);
window.paths = id => Array.from(byId(id).files, f => f.webkitRelativePath || f.name);
window.clearInput = id => byId(id).value = "";
window.pick = id => byId(id).click();
window.copy = text => navigator.clipboard.writeText(text);
window.bottom = () => {
    const thread = byId("thread");
    if (thread) thread.scrollTop = thread.scrollHeight;
};
window.download = text => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], {type:"text/markdown;charset=utf-8"}));
    link.download = "SubQ.md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
document.addEventListener("keydown", e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") byId("close")?.click();
    if (e.target.id === "prompt" && e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat) byId("send").click();
    }
});
function attach(files) {
    const input = byId("files");
    if (!input || input.matches(":disabled")) return;
    input.files = files;
    input.dispatchEvent(new Event("change", {bubbles:true}));
}
document.addEventListener("paste", e => {
    if (e.clipboardData.files.length && (e.target.id==="prompt" || !e.target.matches("input,textarea"))) {
        e.preventDefault();
        attach(e.clipboardData.files);
    }
});
document.addEventListener("dragover", e => {
    if (e.dataTransfer.types.includes("Files")) {
        e.preventDefault();
        document.body.classList.add("drag");
    }
});
document.addEventListener("dragleave", e => {
    if (!e.relatedTarget) document.body.classList.remove("drag");
});
document.addEventListener("drop", e => {
    document.body.classList.remove("drag");
    if (e.dataTransfer.files.length) {
        e.preventDefault();
        attach(e.dataTransfer.files);
    }
});
