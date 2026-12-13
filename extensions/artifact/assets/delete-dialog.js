function confirmArtifactDelete(parent, title) {
  const dialog = document.createElement('dialog');
  dialog.className = 'delete-dialog';
  dialog.setAttribute('aria-labelledby', 'delete-heading');
  dialog.setAttribute('aria-describedby', 'delete-description');
  dialog.setAttribute('closedby', 'any');
  dialog.innerHTML = `<h2 id="delete-heading">Delete artifact?</h2>
    <p id="delete-description">“<strong></strong>” and all its versions will be permanently deleted.</p>
    <form method="dialog"><button value="cancel" autofocus>Cancel</button><button value="delete">Delete artifact</button></form>`;
  dialog.querySelector('strong').textContent = title;
  // Keep Escape and other shortcuts out of the gallery or viewer behind the modal.
  dialog.addEventListener('keydown', event => event.stopPropagation());
  const dismiss = () => dialog.close('cancel');
  window.addEventListener('popstate', dismiss);
  parent.append(dialog);
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close', () => {
    window.removeEventListener('popstate', dismiss);
    dialog.remove();
    resolve(dialog.returnValue === 'delete');
  }, {once:true}));
}
