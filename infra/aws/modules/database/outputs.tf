output "security_group_id" {
  value = aws_security_group.this.id
}

output "address" {
  value = aws_db_instance.this.address
}

output "admin_secret_arn" {
  value = aws_db_instance.this.master_user_secret[0].secret_arn
}

# Read by the safety tests.
output "is_public" {
  value = aws_db_instance.this.publicly_accessible
}

output "is_encrypted" {
  value = aws_db_instance.this.storage_encrypted
}

output "is_protected" {
  value = aws_db_instance.this.deletion_protection
}
