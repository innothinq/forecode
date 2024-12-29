interface Certificate {
    domainName: string;
    certificateName: string;
    subjectAlternativeNames: string[];
    requestDate: Date;
    issueDate: Date;
    expiryDate: Date;
    status: string;
    keyAlgorithm: string;
    publicKey: Buffer;
}

/**
 * Create a certificate for a domain.
 * @param domainName the domain name
 * @param certificateName the certificate name
 * @param keyAlgorithm the key algorithm, e.g. RSA
 * @param subjectAlternativeNames the subject alternative names
 */
export function createCertificate(domainName: string, certificateName?: string, keyAlgorithm?: string, subjectAlternativeNames?: string[]): Promise<void>;

/**
 * Delete a certificate.
 * @param identifier the certificate identifier to delete by, either domain name or certificate name
 */
export function deleteCertificate(identifier: {domainName?: string, certificateName?: string}): Promise<void>;

/**
 * Get a certificate.
 * @param identifier the certificate identifier to get by, either domain name or certificate name
 */
export function getCertificate(identifier: {domainName?: string, certificateName?: string}): Promise<Certificate>;

/**
 * List certificates.
 */
export function listCertificates(): Promise<Certificate[]>;
