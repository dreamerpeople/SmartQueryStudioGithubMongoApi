param (
    [string]$to,
    [string]$subject,
    [string]$body
)

try {
    $outlook = New-Object -ComObject Outlook.Application
    $mail = $outlook.CreateItem(0)
    $mail.To = $to
    $mail.Subject = $subject
    $mail.HTMLBody = $body
    $mail.Send()
    Write-Output "Mail sent successfully via Outlook Desktop"
} catch {
    Write-Error "Failed to send mail: $($_.Exception.Message)"
    exit 1
}
