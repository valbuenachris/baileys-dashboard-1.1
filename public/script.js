const tbody = document.querySelector('#instancesTable tbody')
const modal = document.getElementById('qrModal')
const qrFrame = document.getElementById('qrFrame')
const span = document.getElementsByClassName('close')[0]

async function loadInstances() {
  const res = await fetch('/api/instances')
  const data = await res.json()
  tbody.innerHTML = ''
  data.forEach(row => {
    const tr = document.createElement('tr')
    tr.innerHTML = `
      <td>${row.instance}</td>
      <td>${row.connected ? '✅ Conectado' : '❌ Desconectado'}</td>
      <td>
        <button class="restart" onclick="restartInstance('${row.instance}')">Reiniciar</button>
        <button class="view" onclick="showQR('${row.instance}')">Ver QR</button>
      </td>
    `
    tbody.appendChild(tr)
  })
}

async function restartInstance(instance) {
  await fetch(`/api/restart/${instance}`, { method: 'POST' })
  alert(`Instancia ${instance} reiniciada`)
  loadInstances()
}

function showQR(instance) {
  qrFrame.src = `/api/qr/${instance}`
  modal.style.display = 'block'
}

span.onclick = () => modal.style.display = 'none'
window.onclick = (e) => { if (e.target == modal) modal.style.display = 'none' }

loadInstances()
setInterval(loadInstances, 10000)
