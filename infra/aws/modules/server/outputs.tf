output "instance_id" {
  value = aws_instance.this.id
}

output "security_group_id" {
  value = aws_security_group.this.id
}

output "secret_names" {
  value = [for secret in aws_secretsmanager_secret.app : secret.name]
}

# Read by the safety tests.
output "asks_for_token" {
  value = aws_instance.this.metadata_options[0].http_tokens == "required"
}
